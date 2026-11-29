/* daily-mistake-drill.plugin.js — 回忆训练 · v3.0.0
 *
 * v1.1.0 只有一条 21:00 定时器 + 一个按 reviewedAt 排序的列表（168 行）。
 * v2.x 加了多视图 shell 与自评事件流 —— 但仍停在"到点弹一张卡 → 自评 → 结束"：
 * 一次练习不是一个可以回看的对象，想不起来时写的东西没处放，反复错的题也没有出口。
 *
 * v3.0.0 把它做成**有自己业务实体的模块**（全部存 ctx.data，不进 Store 主集合）：
 *   · sessions 训练会话：{ id, startedAt, endedAt, mode, items[], stats{total,ok,fail} }
 *     —— 一次训练 = 一个会话；可中途退出（partial），可回看任意历史会话与单题结果。
 *   · notes 遗忘笔记：{ id, mistakeId, stem, why, how, tags[], createdAt }
 *     —— 想不起来时写"为什么忘 / 下次怎么记"，与自评绑定；也能单独搜索、编辑、删除。
 *   · plans 强化计划：{ id, mistakeIds[], rounds:3|5, done, startDay, status }
 *     —— 对反复没记住的题建"强化包"，逐轮训练，完成后归档。
 *
 * 【兼容契约 · 一个字都不改】
 *   · PID 'daily-mistake-drill'；工具 id 'daily-mistake-drill-page'；
 *   · 面板 id 'dm-due'；查询 key dm-due / dm-today / dm-stats / dm-weak / dm-interval
 *     （label 与"最久未回顾先来"的口径原样保留）；
 *   · 快捷键 alt+m；config key 'focusOnOpen'；
 *   · 21:00 定时器：at / label / 选最久未回顾的 ms[0] / Modal 三按钮 / 翻答案 details /
 *     写回 reviewedAt + needRetell —— 与 v1.1.0 完全一致，是本站内数据的唯一写入口。
 *
 * 【数据纪律】
 *   · 当前题目与 reviewedAt / needRetell 一律现读 ctx.Store.get()，本插件不缓存副本；
 *   · 训练会话 / 遗忘笔记 / 强化包只存本机插件数据，换设备不自动同步；
 *   · 自评事件不再单存一份：v2 的 dmHistory 在首次挂载时迁移成"每日会话"，
 *     之后所有统计都从 sessions 派生（同一事实只有一个来源）。
 */
;(function () {
  'use strict'

  var VERSION = '3.0.0'
  var PID = 'daily-mistake-drill'
  var NS = 'dm-'
  var SCHEMA = 3

  var K_SESSIONS = 'dmSessions'     // 训练会话（唯一训练记录来源）
  var K_NOTES = 'dmNotes'           // 遗忘笔记
  var K_PLANS = 'dmPlans'           // 强化计划
  var K_RUN = 'dmRun'               // 进行中的训练（切换视图不丢）
  var K_DIAG = 'dmDiag'             // AI 遗忘诊断（缓存，带数据指纹）
  var K_DAILY = 'dmDaily'           // 每日待唤醒数量快照（每天一条）
  var K_CFG = 'dmConfig'            // 插件内部配置
  var K_LAST_VIEW = 'dmLastView'
  var K_FILTER = 'dmFilter'         // 沿用 v1.1.0 的筛选 key
  var K_SUBJECT = 'dmSubject'       // 队列页科目筛选
  var K_SCHEMA = 'dmSchema'         // 数据结构版本（迁移判据）
  var K_UNDO = 'dmUndo'             // 最近一次删除（只留一次）
  var K_HISTORY = 'dmHistory'       // v2 自评事件流：只读迁移，之后置空

  var MAX_SESSIONS = 200
  var MAX_ITEMS = 60                // 单场训练最多题数
  var MAX_NOTES = 400
  var MAX_PLANS = 60
  var MAX_HISTORY = 2400            // 自评事件派生上限
  var MAX_DAILY = 180
  var MAX_TAGS = 5
  var DAY = 86400000

  var MODE_LABEL = { daily: '每日唤醒', manual: '手动练习', filter: '筛选练习', plan: '强化包' }
  var FILTER_LABEL = { due: '待唤醒', all: '全部', done: '已记住' }
  var FILTER_FROM_CONFIG = { '待唤醒': 'due', '全部': 'all', '已记住': 'done' }
  var PLAN_STATUS = { active: '进行中', done: '已完成', archived: '已归档' }

  /* ══════════════ 1. 基础工具（无依赖，可单测） ══════════════ */

  /** 所有渲染进 HTML 的用户输入都必须过这一层 —— 题干/笔记来自拍照、粘贴，不可信 */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d) }
  function clamp(v, a, b, d) { var n = num(v, d === undefined ? a : d); return Math.max(a, Math.min(b, n)) }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function trunc(s, n) { s = flat(s); return s.length > n ? s.slice(0, n - 1) + '…' : s }
  function pad2(n) { return n < 10 ? '0' + n : String(n) }
  function merge(a, b) {
    var o = {}
    Object.keys(a || {}).forEach(function (k) { o[k] = a[k] })
    Object.keys(b || {}).forEach(function (k) { o[k] = b[k] })
    return o
  }
  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.floor(Math.random() * 46656).toString(36)
  }

  function dkey(t) {
    var d = t == null ? new Date() : (t instanceof Date ? t : new Date(t))
    if (isNaN(d.getTime())) d = new Date()
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  function stamp(t) {
    var d = t == null ? new Date() : new Date(t)
    if (isNaN(d.getTime())) d = new Date()
    return dkey(d) + '_' + pad2(d.getHours()) + pad2(d.getMinutes())
  }
  function timeText(ts) {
    var d = new Date(num(ts))
    if (isNaN(d.getTime())) return '时间不明'
    return dkey(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }
  function shiftDay(key, delta) {
    var p = String(key || dkey()).split('-')
    var d = new Date(num(p[0], 1970), num(p[1], 1) - 1, num(p[2], 1))
    d.setDate(d.getDate() + delta)
    return dkey(d)
  }
  function dayDiff(a, b) {
    var pa = String(a || '').split('-'), pb = String(b || '').split('-')
    var da = Date.UTC(num(pa[0]), num(pa[1]) - 1, num(pa[2]))
    var db = Date.UTC(num(pb[0]), num(pb[1]) - 1, num(pb[2]))
    if (!isFinite(da) || !isFinite(db)) return 0
    return Math.round((db - da) / DAY)
  }
  function agoText(iso) {
    if (!iso) return '还没回顾过'
    var d = dayDiff(dkey(iso), dkey())
    if (d <= 0) return '今天回顾过'
    if (d === 1) return '昨天回顾过'
    if (d < 30) return d + ' 天前回顾过'
    return dkey(iso) + ' 回顾过'
  }
  function rate(ok, all) { return all > 0 ? Math.round(ok / all * 100) : 0 }
  function durText(ms) {
    var sec = Math.max(0, Math.round(num(ms) / 1000))
    if (sec < 60) return sec + ' 秒'
    var m = Math.floor(sec / 60), s = sec % 60
    if (m < 60) return m + ' 分' + (s ? ' ' + s + ' 秒' : '')
    var h = Math.floor(m / 60)
    return h + ' 小时 ' + (m % 60) + ' 分'
  }
  function clockText(ms) {
    var sec = Math.max(0, Math.round(num(ms) / 1000))
    return Math.floor(sec / 60) + ':' + pad2(sec % 60)
  }

  /** 图标统一走站内 U.icon，拿不到就退成文字 —— 绝不写原生 emoji（用户明确要求） */
  function I(key, text) {
    try {
      if (typeof U !== 'undefined' && U && typeof U.icon === 'function') {
        var svg = U.icon(key)
        if (svg) return '<span class="' + NS + 'ic" aria-hidden="true">' + svg + '</span>'
      }
    } catch (e) { }
    return '<span class="' + NS + 'ic" aria-hidden="true">' + esc(text || '·') + '</span>'
  }
  function toast(ctx, msg, level) {
    try {
      if (ctx && typeof ctx.notify === 'function') { ctx.notify({ title: String(msg), level: level || 'info', timeout: 3200 }); return }
    } catch (e) { }
    try { if (ctx && ctx.Toast && typeof ctx.Toast.show === 'function') ctx.Toast.show(String(msg), level === 'danger' ? 'error' : (level || 'info')) }
    catch (e2) { }
  }
  function confirmDo(ctx, msg) {
    try { if (ctx && ctx.api && typeof ctx.api.confirm === 'function') return !!ctx.api.confirm(msg) } catch (e) { }
    try { if (typeof window !== 'undefined' && window.confirm) return !!window.confirm(msg) } catch (e2) { }
    return false
  }
  function dataGet(ctx, k, d) {
    try { if (ctx && typeof ctx.data === 'function') { var v = ctx.data(k); return v == null ? d : v } } catch (e) { }
    return d
  }
  function dataSet(ctx, k, v) {
    try { if (ctx && typeof ctx.data === 'function') ctx.data(k, v) } catch (e) { }
    return v
  }
  function keepGet(ctx, k, d) {
    try { if (ctx && ctx.keep && typeof ctx.keep.get === 'function') { var v = ctx.keep.get(k); return v == null ? d : v } } catch (e) { }
    return d
  }
  function keepSet(ctx, k, v) {
    try { if (ctx && ctx.keep && typeof ctx.keep.set === 'function') ctx.keep.set(k, v) } catch (e) { }
  }
  function safeStore(ctx) {
    try { return (ctx && ctx.Store && typeof ctx.Store.get === 'function') ? (ctx.Store.get() || {}) : {} } catch (e) { return {} }
  }
  function configOf(ctx, key, dflt) {
    try {
      var c = ctx && ctx.config
      if (typeof c === 'function') { var a = c(key); if (a != null) return a }
      if (c && typeof c === 'object' && c[key] != null) return c[key]
    } catch (e) { }
    return dflt
  }
  function aiReady(ctx) {
    try { return !!(ctx && ctx.ai && typeof ctx.ai.has === 'function' && ctx.ai.has()) } catch (e) { return false }
  }

  /* ══════════════ 2. 配置层 ══════════════ */

  function cfgGet(ctx) {
    var d = {
      focusOnOpen: '待唤醒', showPanel: true, autoRecord: true,
      baseInterval: 3, weakTimes: 2, sessionSize: 10, notePrompt: true
    }
    var got = dataGet(ctx, K_CFG, null)
    if (!got || typeof got !== 'object') return d
    if (FILTER_FROM_CONFIG[got.focusOnOpen]) d.focusOnOpen = got.focusOnOpen
    d.showPanel = got.showPanel !== false
    d.autoRecord = got.autoRecord !== false
    d.notePrompt = got.notePrompt !== false
    if ([3, 5, 7].indexOf(num(got.baseInterval, 3)) >= 0) d.baseInterval = num(got.baseInterval, 3)
    d.weakTimes = clamp(got.weakTimes, 2, 5, 2)
    if ([5, 10, 15, 20].indexOf(num(got.sessionSize, 10)) >= 0) d.sessionSize = num(got.sessionSize, 10)
    return d
  }
  function cfgSet(ctx, patch) {
    var d = cfgGet(ctx)
    Object.keys(patch || {}).forEach(function (k) { if (k in d) d[k] = patch[k] })
    return dataSet(ctx, K_CFG, d)
  }
  function filterOf(ctx) {
    var f = 'due'
    try { if (ctx && ctx.keep && typeof ctx.keep.get === 'function') f = ctx.keep.get(K_FILTER) || f } catch (e) { }
    if (!FILTER_LABEL[f]) {
      var label = String(configOf(ctx, 'focusOnOpen', cfgGet(ctx).focusOnOpen))
      f = FILTER_FROM_CONFIG[label] || 'due'
    }
    return f
  }
  function setFilter(ctx, f) { if (FILTER_LABEL[f]) keepSet(ctx, K_FILTER, f) }
  function subjectOf(ctx) { return flat(keepGet(ctx, K_SUBJECT, '全部')) || '全部' }
  function setSubject(ctx, s) { keepSet(ctx, K_SUBJECT, s) }

  /* ══════════════ 3. 来源层：当前错题现读 Store ══════════════ */

  /**
   * 当前错题：沿用 v1.1.0 的口径与排序（reviewedAt 或 createdAt 升序，最久未回顾的排第一）。
   * 这里得出的是"当前值"，绝不写回 ctx.data。
   */
  function mistakesOf(ctx) {
    var s = safeStore(ctx)
    var ms = Array.isArray(s.mistakes) ? s.mistakes.filter(function (m) { return m && (m.stem || m.desc) }) : []
    return ms.slice().sort(function (a, b) {
      return String(a.reviewedAt || a.createdAt || '').localeCompare(String(b.reviewedAt || b.createdAt || ''))
    })
  }
  function isDue(m) { return !!m && (!m.reviewedAt || !!m.needRetell) }
  function dueOf(all) { return (all || []).filter(isDue) }
  function shownOf(all, f) {
    if (f === 'due') return dueOf(all)
    if (f === 'done') return (all || []).filter(function (m) { return !!m.reviewedAt && !m.needRetell })
    return all || []
  }
  function subjectOfMistake(m) {
    var keys = ['subject', 'subjectName', 'category', 'tag', 'tags', 'group', 'course', 'type']
    for (var i = 0; i < keys.length; i++) {
      var v = m && m[keys[i]]
      if (Array.isArray(v)) v = v.length ? v[0] : ''
      if (v && typeof v === 'object') v = v.name || v.title || ''
      var t = flat(v)
      if (t && t !== 'undefined' && t !== 'null') return trunc(t, 14)
    }
    return '未分类'
  }
  function subjectClean(s) {
    var t = flat(s)
    return t && t !== 'undefined' ? trunc(t, 14) : '未分类'
  }
  function subjectsOf(all) {
    var map = {}, out = []
    ;(all || []).forEach(function (m) {
      var s = subjectOfMistake(m)
      if (!map[s]) { map[s] = 1; out.push(s) }
    })
    return out.sort(function (a, b) { return a.localeCompare(b) })
  }

  /* ══════════════ 4. 实体层：会话 / 笔记 / 强化包 ══════════════ */

  /**
   * 会话里的单题记录。
   * ok 只认 true/false —— null 表示"还没自评"，这种题不会进最终会话。
   * selfNote 是当时的文本快照；noteId 指向笔记实体（笔记之后被编辑，历史快照不变）。
   */
  function normItem(x) {
    if (!x || typeof x !== 'object') return null
    var stem = flat(x.stem)
    if (!stem) return null
    var okv = (x.ok === true || x.ok === false) ? x.ok : null
    return {
      mistakeId: String(x.mistakeId == null ? '' : x.mistakeId),
      stem: trunc(stem, 220),
      subject: subjectClean(x.subject),
      answer: String(x.answer == null ? '' : x.answer).slice(0, 800),
      solution: String(x.solution == null ? '' : x.solution).slice(0, 1600),
      options: Array.isArray(x.options) ? x.options.map(function (o) { return flat(o).slice(0, 200) }).filter(Boolean).slice(0, 8) : [],
      ok: okv,
      ms: Math.max(0, num(x.ms, 0)),
      at: num(x.at, 0),
      selfNote: String(x.selfNote == null ? '' : x.selfNote).slice(0, 800),
      noteId: String(x.noteId == null ? '' : x.noteId)
    }
  }
  function mkItem(m, ok, extra) {
    var e = extra || {}
    return normItem({
      mistakeId: String(m.id == null ? '' : m.id),
      stem: m.stem || m.desc || '',
      subject: subjectOfMistake(m),
      answer: m.answer == null ? '' : m.answer,
      solution: m.solution == null ? '' : m.solution,
      options: m.options,
      ok: ok,
      ms: e.ms, at: Date.now(),
      selfNote: e.selfNote, noteId: e.noteId
    })
  }
  function itemsStats(items) {
    var ok = 0, fail = 0
    ;(items || []).forEach(function (it) {
      if (it.ok === true) ok++
      else if (it.ok === false) fail++
    })
    return { total: ok + fail, ok: ok, fail: fail }
  }

  function normSession(x) {
    if (!x || typeof x !== 'object') return null
    var items = Array.isArray(x.items) ? x.items.map(normItem).filter(function (it) { return it && it.ok !== null }) : []
    if (!items.length) return null
    items = items.slice(0, MAX_ITEMS)
    var mode = MODE_LABEL[x.mode] ? x.mode : 'manual'
    var started = num(x.startedAt, num(items[0].at, Date.now()))
    var ended = num(x.endedAt, num(items[items.length - 1].at, started))
    if (ended < started) ended = started
    return {
      id: String(x.id || uid('s')),
      startedAt: started,
      endedAt: ended,
      mode: mode,
      items: items,
      stats: itemsStats(items),          // 永远重算，不信存档里的旧数字
      partial: !!x.partial,
      planId: String(x.planId || '')
    }
  }
  function sessionsGet(ctx) {
    var arr = dataGet(ctx, K_SESSIONS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_SESSIONS; i++) {
      var s = normSession(arr[i])
      if (s) out.push(s)
    }
    out.sort(function (a, b) { return b.startedAt - a.startedAt })
    return out
  }
  function sessionsSave(ctx, arr) {
    var out = (arr || []).slice(0, MAX_SESSIONS)
    dataSet(ctx, K_SESSIONS, out)
    return out
  }
  function mkSession(mode, items, meta) {
    var m = meta || {}
    var clean = (items || []).map(normItem).filter(function (it) { return it && it.ok !== null })
    var started = num(m.startedAt, clean.length ? num(clean[0].at, Date.now()) : Date.now())
    var ended = num(m.endedAt, clean.length ? num(clean[clean.length - 1].at, Date.now()) : Date.now())
    return normSession({
      id: m.id || uid('s'), startedAt: started, endedAt: ended,
      mode: mode, items: clean, partial: !!m.partial, planId: m.planId || ''
    })
  }
  function findSession(arr, id) {
    for (var i = 0; i < (arr || []).length; i++) if (arr[i].id === String(id)) return arr[i]
    return null
  }
  function sessionRate(s) { return s ? rate(s.stats.ok, s.stats.total) : 0 }

  function normNote(x) {
    if (!x || typeof x !== 'object') return null
    var why = String(x.why == null ? '' : x.why).slice(0, 600)
    var how = String(x.how == null ? '' : x.how).slice(0, 600)
    if (!flat(why) && !flat(how)) return null
    var tags = Array.isArray(x.tags) ? x.tags.map(function (t) { return flat(t).slice(0, 18) }).filter(Boolean).slice(0, MAX_TAGS) : []
    return {
      id: String(x.id || uid('n')),
      mistakeId: String(x.mistakeId == null ? '' : x.mistakeId),
      stem: trunc(flat(x.stem) || '（无题干）', 180),
      why: why,
      how: how,
      tags: tags,
      createdAt: num(x.createdAt, Date.now()),
      updatedAt: num(x.updatedAt, num(x.createdAt, Date.now())),
      sessionId: String(x.sessionId || '')
    }
  }
  function notesGet(ctx) {
    var arr = dataGet(ctx, K_NOTES, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_NOTES; i++) {
      var n = normNote(arr[i])
      if (n) out.push(n)
    }
    out.sort(function (a, b) { return b.createdAt - a.createdAt })
    return out
  }
  function notesSave(ctx, arr) {
    var out = (arr || []).slice(0, MAX_NOTES)
    dataSet(ctx, K_NOTES, out)
    return out
  }
  function upsertNote(arr, note) {
    var out = [], hit = false
    for (var i = 0; i < (arr || []).length; i++) {
      if (arr[i].id === note.id) { out.push(note); hit = true }
      else out.push(arr[i])
    }
    if (!hit) out.unshift(note)
    return out
  }
  function findNote(arr, id) {
    for (var i = 0; i < (arr || []).length; i++) if (arr[i].id === String(id)) return arr[i]
    return null
  }
  function noteSelfText(n) {
    if (!n) return ''
    return trunc([flat(n.why), flat(n.how)].filter(Boolean).join(' / '), 200)
  }

  function normPlan(x) {
    if (!x || typeof x !== 'object') return null
    var ids = Array.isArray(x.mistakeIds) ? x.mistakeIds.map(function (v) { return String(v == null ? '' : v) }) : []
    var seen = {}, clean = []
    ids.forEach(function (id) { if (id && !seen[id]) { seen[id] = 1; clean.push(id) } })
    if (!clean.length) return null
    var rounds = num(x.rounds, 3) === 5 ? 5 : 3
    var done = clamp(x.done, 0, rounds, 0)
    var status = PLAN_STATUS[x.status] ? x.status : 'active'
    if (done >= rounds && status === 'active') status = 'done'
    return {
      id: String(x.id || uid('p')),
      title: trunc(flat(x.title) || ('强化包 · ' + clean.length + ' 题'), 40),
      mistakeIds: clean.slice(0, 30),
      rounds: rounds,
      done: done,
      startDay: /^\d{4}-\d{2}-\d{2}$/.test(String(x.startDay || '')) ? String(x.startDay) : dkey(),
      status: status,
      createdAt: num(x.createdAt, Date.now()),
      updatedAt: num(x.updatedAt, num(x.createdAt, Date.now()))
    }
  }
  function plansGet(ctx) {
    var arr = dataGet(ctx, K_PLANS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_PLANS; i++) {
      var p = normPlan(arr[i])
      if (p) out.push(p)
    }
    out.sort(function (a, b) {
      var sa = a.status === 'active' ? 0 : 1, sb = b.status === 'active' ? 0 : 1
      if (sa !== sb) return sa - sb
      return b.createdAt - a.createdAt
    })
    return out
  }
  function plansSave(ctx, arr) {
    var out = (arr || []).slice(0, MAX_PLANS)
    dataSet(ctx, K_PLANS, out)
    return out
  }
  function findPlan(arr, id) {
    for (var i = 0; i < (arr || []).length; i++) if (arr[i].id === String(id)) return arr[i]
    return null
  }
  function planTitleOf(items) {
    var first = items && items.length ? flat(items[0].stem) : ''
    return trunc(first ? ('强化 · ' + first) : ('强化包 · ' + (items || []).length + ' 题'), 40)
  }

  /* ══════════════ 5. 写回层：Store 是 reviewedAt / needRetell 的唯一落点 ══════════════ */

  /**
   * 自评写回：字段与 v1.1.0 完全一致 —— reviewedAt 写 ISO 时间戳，
   * 没记住时打 needRetell，记住时若曾打过则清掉。
   */
  function writeBack(ctx, m, remembered) {
    if (!m) return false
    var touched = false
    try {
      ctx.Store.update(function (s) {
        var arr = Array.isArray(s.mistakes) ? s.mistakes : []
        for (var i = 0; i < arr.length; i++) {
          var t = arr[i]
          if (!t) continue
          if (String(t.id) === String(m.id) || (!t.id && t === m)) {
            t.reviewedAt = new Date().toISOString()
            if (!remembered) t.needRetell = true
            else if (t.needRetell) t.needRetell = false
            touched = true
            break
          }
        }
      })
    } catch (e) { }
    return touched
  }

  function appendSession(ctx, s) {
    var arr = sessionsGet(ctx)
    arr.unshift(s)
    sessionsSave(ctx, arr)
    return s
  }

  /** 21:00 弹窗 / 队列里的一次性自评：写回 + 记一场单题会话（mode=daily） */
  function mark(ctx, m, remembered) {
    if (!m) return false
    var touched = writeBack(ctx, m, remembered)
    var it = mkItem(m, !!remembered, { ms: 0 })
    var s = mkSession('daily', [it], { startedAt: Date.now(), endedAt: Date.now() })
    if (s) appendSession(ctx, s)
    recordDaily(ctx, true)
    toast(ctx, remembered ? '已记录：记住了，它会更晚再来' : '已标记：没记住，明天的队列里它排前面',
      remembered ? 'success' : 'info')
    return touched
  }

  /* ══════════════ 6. 迁移与派生：自评事件从会话算，不另存一份 ══════════════ */

  /**
   * v2 的 dmHistory 是一条条自评事件；v3 把它按天并成 mode=daily 的会话，
   * 之后 dmHistory 置空 —— 统计只从 sessions 派生，避免同一事实两份。
   */
  function migrate(ctx) {
    var v = num(dataGet(ctx, K_SCHEMA, 0))
    if (v >= SCHEMA) return
    var legacy = dataGet(ctx, K_HISTORY, null)
    if (Array.isArray(legacy) && legacy.length) {
      var sessions = sessionsGet(ctx)
      if (!sessions.length) {
        var byDay = {}, order = []
        legacy.forEach(function (x) {
          if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.day || ''))) return
          var day = String(x.day)
          if (!byDay[day]) { byDay[day] = []; order.push(day) }
          byDay[day].push(x)
        })
        var built = []
        order.forEach(function (day) {
          var evs = byDay[day].slice().sort(function (a, b) { return num(a.at) - num(b.at) })
          var items = evs.map(function (x) {
            return normItem({
              mistakeId: x.id, stem: x.stem, subject: x.subject,
              ok: !!x.remembered, at: num(x.at, Date.now()), ms: 0
            })
          }).filter(Boolean)
          var s = mkSession('daily', items, {
            startedAt: items.length ? items[0].at : Date.now(),
            endedAt: items.length ? items[items.length - 1].at : Date.now()
          })
          if (s) built.push(s)
        })
        if (built.length) sessionsSave(ctx, built.concat(sessions))
      }
      dataSet(ctx, K_HISTORY, null)
    }
    dataSet(ctx, K_SCHEMA, SCHEMA)
  }

  /** 自评事件流（给 dm-stats / dm-weak / dm-interval 用）：从会话派生 */
  function histGet(ctx) {
    var out = []
    sessionsGet(ctx).forEach(function (s) {
      var day = dkey(s.startedAt)
      s.items.forEach(function (it) {
        out.push({
          day: day, at: num(it.at, s.startedAt),
          id: String(it.mistakeId || ''), mid: String(it.mistakeId || ''),
          stem: flat(it.stem), subject: subjectClean(it.subject),
          remembered: it.ok === true
        })
      })
    })
    out.sort(function (a, b) { return a.at - b.at })
    return out.slice(-MAX_HISTORY)
  }
  function histOfDay(hist, day) {
    return (hist || []).filter(function (x) { return x.day === day })
  }

  function dailyGet(ctx) {
    var arr = dataGet(ctx, K_DAILY, null)
    if (!Array.isArray(arr)) return []
    return arr.filter(function (x) { return x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.day || '')) })
      .map(function (x) {
        return { day: String(x.day), due: num(x.due), total: num(x.total), graded: num(x.graded), at: num(x.at) }
      })
      .sort(function (a, b) { return String(a.day).localeCompare(String(b.day)) })
      .slice(-MAX_DAILY)
  }
  function dailySave(ctx, arr) {
    var out = (arr || []).slice(-MAX_DAILY)
    dataSet(ctx, K_DAILY, out)
    return out
  }
  /** 每天最多一条；force=true 用当前值覆盖今天那条。 */
  function recordDaily(ctx, force) {
    var all = mistakesOf(ctx), due = dueOf(all).length
    var day = dkey()
    var arr = dailyGet(ctx)
    var gradedToday = histGet(ctx).filter(function (x) { return x.day === day }).length
    var last = arr.length ? arr[arr.length - 1] : null
    if (last && last.day === day && !force) return arr
    var rec = { day: day, due: due, total: all.length, graded: gradedToday, at: Date.now() }
    if (last && last.day === day) arr[arr.length - 1] = rec
    else arr.push(rec)
    return dailySave(ctx, arr)
  }

  /* ══════════════ 7. 分析层：有依据的判断 ══════════════ */

  function failureMap(hist) {
    var map = {}
    ;(hist || []).forEach(function (x) {
      var k = x.id || ('stem:' + x.stem)
      if (!map[k]) map[k] = { id: k, stem: x.stem, subject: x.subject, miss: 0, ok: 0, lastAt: 0, lastOk: false }
      var r = map[k]
      if (x.remembered) r.ok++
      else r.miss++
      if (x.at >= r.lastAt) { r.lastAt = x.at; r.lastOk = x.remembered }
      if (!r.stem) r.stem = x.stem
    })
    return map
  }
  function weakList(map, times) {
    var out = []
    Object.keys(map || {}).forEach(function (k) {
      var r = map[k]
      if (r.miss >= Math.max(2, num(times, 2))) out.push(r)
    })
    return out.sort(function (a, b) {
      if (b.miss !== a.miss) return b.miss - a.miss
      return b.lastAt - a.lastAt
    })
  }
  function recurringStats(hist) {
    var map = failureMap(hist)
    var multi = 0, total = 0
    Object.keys(map).forEach(function (k) {
      total++
      if (map[k].miss >= 2) multi++
    })
    return { total: total, multi: multi }
  }
  function gradeSeries(hist, days) {
    var map = {}
    ;(hist || []).forEach(function (x) {
      if (!map[x.day]) map[x.day] = { ok: 0, no: 0 }
      if (x.remembered) map[x.day].ok++
      else map[x.day].no++
    })
    var out = []
    for (var i = days - 1; i >= 0; i--) {
      var k = shiftDay(dkey(), -i)
      var v = map[k] || { ok: 0, no: 0 }
      out.push({ day: k, ok: v.ok, no: v.no, has: !!map[k] })
    }
    return out
  }
  function statsOf(hist, days) {
    var s = gradeSeries(hist, days || 7)
    var ok = 0, no = 0
    s.forEach(function (x) { ok += x.ok; no += x.no })
    var half = Math.floor(s.length / 2)
    var headOk = 0, headAll = 0, tailOk = 0, tailAll = 0
    s.forEach(function (x, i) {
      if (i < half) { headOk += x.ok; headAll += x.ok + x.no }
      else { tailOk += x.ok; tailAll += x.ok + x.no }
    })
    var delta = rate(tailOk, tailAll) - rate(headOk, headAll)
    return {
      series: s, ok: ok, no: no, all: ok + no, rate: rate(ok, ok + no),
      delta: delta, trend: tailAll === 0 || headAll === 0 ? 'unknown' : (delta >= 5 ? 'up' : (delta <= -5 ? 'down' : 'flat'))
    }
  }

  /** 间隔建议：只按"累计忘记次数 + 当前 reviewedAt"给区间，不冒充记忆算法。 */
  function intervalOf(r, cfg, m) {
    var miss = r ? r.miss : 0
    var ok = r ? r.ok : 0
    var base = num(cfg.baseInterval, 3)
    if (miss >= 2) return { days: 1, text: '累计忘 ' + miss + ' 次，建议明天再唤醒' }
    if (miss === 1) return { days: base, text: '忘过 1 次，建议 ' + base + ' 天后再来' }
    if (ok >= 3 && miss === 0) return { days: base * 5, text: '连对 ' + ok + ' 次，建议 ' + (base * 5) + ' 天后再来' }
    if (ok >= 1 && miss === 0) return { days: base * 2, text: '记住 ' + ok + ' 次，建议 ' + (base * 2) + ' 天后再来' }
    return { days: base, text: '还没有足够自评记录，先按 ' + base + ' 天试一次' }
  }

  function insightsOf(S) {
    var out = []
    var hist = S.hist || [], cfg = S.cfg
    var st = statsOf(hist, 7)
    var due = S.dueList.length
    var rec = recurringStats(hist)
    var todayGraded = hist.filter(function (x) { return x.day === dkey() }).length

    if (hist.length < 3) {
      out.push({ level: 'info', title: '自评记录还不足以判断趋势',
        body: '目前只有 ' + hist.length + ' 条自评（至少 3 条才看趋势）。在这之前这里不编结论，先练一场再说。' })
    } else if (st.trend === 'down') {
      out.push({ level: 'warn', title: '记住率在往下走',
        body: '近 7 天自评 ' + st.all + ' 次，记住 ' + st.ok + ' 次（' + st.rate + '%），'
          + '比前半段低 ' + Math.abs(st.delta) + ' 个百分点。先查是不是复习间隔拉得太长。' })
    } else if (st.trend === 'up') {
      out.push({ level: 'good', title: '记住率在回升',
        body: '近 7 天自评 ' + st.all + ' 次，记住 ' + st.ok + ' 次（' + st.rate + '%），'
          + '比前半段高 ' + st.delta + ' 个百分点。当前节奏可以继续。' })
    } else {
      out.push({ level: 'info', title: '记住率基本持平',
        body: '近 7 天自评 ' + st.all + ' 次，记住 ' + st.ok + ' 次（' + st.rate + '%）。'
          + '没有明显涨跌，这时更该看具体哪几题反复错。' })
    }
    if (rec.multi > 0) {
      var w = weakList(S.fails, cfg.weakTimes)
      out.push({ level: 'warn', title: '有 ' + rec.multi + ' 题反复没记住',
        body: '在 ' + rec.total + ' 道被自评过的题里，' + rec.multi + ' 道至少忘过两次；'
          + '其中「' + trunc(w[0].stem || '未命名题目', 22) + '」忘了 ' + w[0].miss + ' 次。建议建一个强化包。' })
    } else if (hist.length >= 3) {
      out.push({ level: 'good', title: '没有出现反复忘记的题',
        body: '已自评的 ' + rec.total + ' 道题里，没有哪道忘过两次以上。' })
    }
    if (due >= 5) {
      out.push({ level: 'warn', title: '待唤醒已经堆到 ' + due + ' 道',
        body: '一次翻完不如每天清最老的几道，抗遗忘效果更好。' })
    }
    if (todayGraded === 0 && due > 0) {
      out.push({ level: 'info', title: '今天还没有自评记录',
        body: '待唤醒 ' + due + ' 道。每天 21:00 的提醒弹的就是最久未回顾那道，也可以现在开一场训练。' })
    }
    if (!out.length) {
      out.push({ level: 'info', title: '暂时没有可说的结论',
        body: '待唤醒 0 道，历史里也没有可归纳的模式。这是数据事实，不是"学得很好"的证明。' })
    }
    return out.slice(0, 6)
  }

  /* ══════════════ 8. 撤销（只留最近一次） ══════════════ */

  function undoGet(ctx) {
    var u = dataGet(ctx, K_UNDO, null)
    if (!u || !u.kind) return null
    var sessions = Array.isArray(u.sessions) ? u.sessions.map(normSession).filter(Boolean) : []
    var notes = Array.isArray(u.notes) ? u.notes.map(normNote).filter(Boolean) : []
    var plans = Array.isArray(u.plans) ? u.plans.map(normPlan).filter(Boolean) : []
    if (!sessions.length && !notes.length && !plans.length) return null
    return { at: num(u.at), kind: String(u.kind), label: flat(u.label) || '删除', sessions: sessions, notes: notes, plans: plans }
  }
  function undoSet(ctx, kind, label, payload) {
    var p = payload || {}
    return dataSet(ctx, K_UNDO, { at: Date.now(), kind: kind, label: label, sessions: p.sessions || [], notes: p.notes || [], plans: p.plans || [] })
  }
  function undoClear(ctx) { dataSet(ctx, K_UNDO, null) }

  /* ══════════════ 9. 样式（完整设计层，含夜间与窄屏） ══════════════ */

  var CSS = [
    '.' + NS + 'page{display:flex;flex-direction:column;gap:12px;max-width:1180px;margin:0 auto}',
    '.' + NS + 'hero{border-radius:14px;padding:17px 19px;background:var(--glass-bg);border:1px solid var(--line);position:relative;overflow:hidden}',
    '.' + NS + 'hero:after{content:"";position:absolute;right:-40px;top:-60px;width:180px;height:180px;border-radius:50%;background:radial-gradient(circle,var(--accent-text),transparent 70%);opacity:.1;pointer-events:none}',
    '.' + NS + 'hero h3{margin:0 0 6px;font-size:16px;display:flex;align-items:center;gap:8px}',
    '.' + NS + 'hero p{margin:0;color:var(--text-secondary);font-size:12.5px;line-height:1.75}',
    '.' + NS + 'tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:8px}',
    '.' + NS + 'tab{border:1px solid var(--line);background:transparent;color:var(--text-secondary);border-radius:9px;padding:6px 13px;font-size:12px;cursor:pointer;transition:.16s}',
    '.' + NS + 'tab:hover{border-color:var(--accent-text);color:var(--text-primary)}',
    '.' + NS + 'tab.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}',
    '.' + NS + 'kpi{border:1px solid var(--line);border-radius:11px;padding:11px 12px;background:var(--glass-bg);min-width:0}',
    '.' + NS + 'kpi b{display:block;font-size:19px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.' + NS + 'kpi span{font-size:11px;color:var(--text-secondary)}',
    '.' + NS + 'kpi i{font-style:normal;font-size:10px;margin-left:4px;color:var(--text-secondary)}',
    '.' + NS + 'card{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--glass-bg)}',
    '.' + NS + 'card h4{margin:0 0 10px;font-size:13.5px;display:flex;align-items:center;gap:7px}',
    '.' + NS + 'card-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap}',
    '.' + NS + 'card-hd h4{margin:0}',
    '.' + NS + 'grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
    '.' + NS + 'grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}',
    '.' + NS + 'src{border:1px solid var(--line);border-radius:11px;padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0}',
    '.' + NS + 'src b{font-size:12.5px;display:flex;align-items:center;gap:6px}',
    '.' + NS + 'src p{margin:0;font-size:11.5px;line-height:1.7;color:var(--text-secondary)}',
    '.' + NS + 'recall{border:1px solid var(--line);border-radius:13px;padding:16px 18px;background:var(--glass-bg);position:relative}',
    '.' + NS + 'stem{font-size:14px;line-height:1.85;white-space:pre-wrap;word-break:break-word}',
    '.' + NS + 'opts{margin-top:8px;color:var(--text-secondary);font-size:12.5px;line-height:1.8}',
    '.' + NS + 'ans{margin-top:12px;border-top:1px dashed var(--line);padding-top:11px;font-size:12.5px;line-height:1.85;color:var(--text-secondary);white-space:pre-wrap;word-break:break-word}',
    '.' + NS + 'hint{margin-top:12px;padding:11px;border-radius:9px;border:1px dashed var(--line);font-size:12.5px;color:var(--text-secondary);line-height:1.75}',
    '.' + NS + 'meta{display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--text-secondary);margin-bottom:9px}',
    '.' + NS + 'tag{border:1px solid var(--line);border-radius:999px;padding:2px 8px;font-size:10.5px;color:var(--text-secondary);display:inline-block}',
    '.' + NS + 'tag.warn{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'tag.ok{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
    '.' + NS + 'tag.acc{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:11px;align-items:center}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s;font-family:inherit}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn:disabled{opacity:.45;cursor:not-allowed}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.ok{background:var(--ok,#2e9e5b);border-color:var(--ok,#2e9e5b);color:#fff}',
    '.' + NS + 'btn.no{background:var(--danger,#d9534f);border-color:var(--danger,#d9534f);color:#fff}',
    '.' + NS + 'btn.sm{padding:3px 9px;font-size:11px}',
    '.' + NS + 'note{display:flex;gap:9px;padding:9px 11px;border-radius:10px;margin-bottom:8px;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.7}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue,var(--accent-text))}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'chips{display:flex;gap:6px;flex-wrap:wrap}',
    '.' + NS + 'chip{border:1px solid var(--line);background:transparent;color:var(--text-secondary);border-radius:999px;padding:4px 11px;font-size:11px;cursor:pointer;font-family:inherit}',
    '.' + NS + 'chip.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'item{border:1px solid var(--line);border-radius:11px;padding:11px 13px;background:var(--glass-bg)}',
    '.' + NS + 'item + .item{margin-top:8px}',
    '.' + NS + 'item .top{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}',
    '.' + NS + 'item .t{font-size:12.5px;line-height:1.7;word-break:break-word;min-width:0}',
    '.' + NS + 'row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;padding:8px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'row:last-child{border-bottom:0}',
    '.' + NS + 'row span{color:var(--text-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.' + NS + 'row b{white-space:nowrap}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line);word-break:break-word}',
    '.' + NS + 'table tr:last-child td{border-bottom:0}',
    '.' + NS + 'chart{display:flex;align-items:flex-end;gap:6px;height:122px;padding:6px 2px 21px;position:relative}',
    '.' + NS + 'col{flex:1;min-width:14px;height:100%;display:flex;flex-direction:column-reverse;justify-content:flex-start;gap:1px;position:relative}',
    '.' + NS + 'col i{display:block;width:100%;border-radius:3px 3px 0 0;min-height:0}',
    '.' + NS + 'col i.ok{background:var(--ok,#2e9e5b);opacity:.85}',
    '.' + NS + 'col i.no{background:var(--danger,#d9534f);opacity:.8}',
    '.' + NS + 'col.empty{background:var(--line);opacity:.4;border-radius:4px 4px 0 0}',
    '.' + NS + 'col em{position:absolute;bottom:-19px;left:-5px;right:-5px;text-align:center;font-size:9.5px;font-style:normal;color:var(--text-secondary);white-space:nowrap}',
    '.' + NS + 'legend{display:flex;gap:12px;font-size:11px;color:var(--text-secondary);margin-top:4px}',
    '.' + NS + 'legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:4px;vertical-align:0}',
    '.' + NS + 'field{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px}',
    '.' + NS + 'field:last-child{border-bottom:0}',
    '.' + NS + 'field label{color:var(--text-secondary)}',
    '.' + NS + 'field select,.' + NS + 'inp{border:1px solid var(--line);border-radius:8px;background:var(--bg-muted,var(--glass-bg));color:var(--text-primary);padding:5px 9px;font-size:12px;font-family:inherit;box-sizing:border-box}',
    '.' + NS + 'inp:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'ta{width:100%;min-height:74px;resize:vertical;line-height:1.7;padding:8px 10px}',
    '.' + NS + 'bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.85;padding:16px 0;text-align:center}',
    '.' + NS + 'ic{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '.' + NS + 'prog{height:8px;border-radius:99px;background:var(--line);overflow:hidden;margin:7px 0 3px}',
    '.' + NS + 'prog i{display:block;height:100%;border-radius:99px;background:var(--accent-text);transition:width .2s}',
    '.' + NS + 'run-hd{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px;color:var(--text-secondary)}',
    '.' + NS + 'notebox{margin-top:11px;padding:11px 12px;border:1px dashed var(--accent-text);border-radius:10px;background:var(--bg-muted,rgba(0,0,0,.02))}',
    '.' + NS + 'notebox .hd{font-size:11.5px;color:var(--text-secondary);margin-bottom:6px}',
    '.' + NS + 'notebox .' + NS + 'inp{margin-bottom:7px;width:100%}',
    '.' + NS + 'dots{display:flex;gap:4px;align-items:center}',
    '.' + NS + 'dots i{width:9px;height:9px;border-radius:50%;background:var(--line);display:inline-block}',
    '.' + NS + 'dots i.done{background:var(--ok,#2e9e5b)}',
    '.' + NS + 'dots i.now{background:var(--accent-text);box-shadow:0 0 0 2px var(--accent-text) inset;opacity:.45}',
    '.' + NS + 'pager{display:flex;gap:8px;align-items:center;justify-content:center;margin-top:10px;font-size:11.5px;color:var(--text-secondary)}',
    '.' + NS + 'panel{display:flex;flex-direction:column;gap:8px;font-size:12px}',
    '.' + NS + 'panel .kpi{display:flex;justify-content:space-between;align-items:center}',
    '.' + NS + 'panel .kpi b{font-size:19px;color:var(--accent-text)}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}.' + NS + 'grid2{grid-template-columns:1fr}.' + NS + 'grid3{grid-template-columns:1fr}}',
    'html[data-theme="night"] .' + NS + 'col i.ok{opacity:.7}'
  ].join('\n')

  function style(ctx) {
    try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { }
  }

  /* ══════════════ 10. 训练引擎 ══════════════ */

  function runGet(ctx) {
    var r = dataGet(ctx, K_RUN, null)
    if (!r || !Array.isArray(r.items) || !r.items.length) return null
    var items = r.items.map(normItem).filter(Boolean).slice(0, MAX_ITEMS)
    if (!items.length) return null
    return {
      id: String(r.id || uid('s')),
      mode: MODE_LABEL[r.mode] ? r.mode : 'manual',
      startedAt: num(r.startedAt, Date.now()),
      items: items,
      idx: clamp(r.idx, 0, items.length - 1, 0),
      flipped: !!r.flipped,
      planId: String(r.planId || ''),
      shownAt: num(r.shownAt, Date.now())
    }
  }
  function runSave(ctx, r) {
    if (!r) { dataSet(ctx, K_RUN, null); return null }
    dataSet(ctx, K_RUN, r)
    return r
  }
  function runClear(ctx) { dataSet(ctx, K_RUN, null) }

  /** 从待唤醒 / 科目 / 时长 / 强化包 组一场训练；返回 null 表示没有可练的题 */
  function buildRun(ctx, kind, opt) {
    var o = opt || {}
    var cfg = cfgGet(ctx)
    var all = mistakesOf(ctx)
    var picks = []
    var mode = 'manual'
    var planId = ''

    if (kind === 'plan') {
      var plan = findPlan(plansGet(ctx), o.planId)
      if (!plan) return null
      planId = plan.id
      mode = 'plan'
      plan.mistakeIds.forEach(function (id) {
        var m = null
        for (var i = 0; i < all.length; i++) if (String(all[i].id == null ? '' : all[i].id) === String(id)) { m = all[i]; break }
        if (m) picks.push(m)
      })
    } else {
      var pool = dueOf(all)
      if (kind === 'subject') {
        var sub = o.subject || '全部'
        pool = sub === '全部' ? pool : pool.filter(function (m) { return subjectOfMistake(m) === sub })
        mode = 'filter'
      } else if (kind === 'time') {
        mode = 'filter'
      } else {
        mode = 'manual'
      }
      var want = num(o.count, cfg.sessionSize)
      if (kind === 'time') {
        /* 按时长：每题按 75 秒估，题目数取整，给一个诚实的上限 */
        want = clamp(Math.round(num(o.minutes, 10) * 60 / 75), 2, MAX_ITEMS, 10)
      }
      picks = pool.slice(0, clamp(want, 1, MAX_ITEMS, cfg.sessionSize))
    }

    if (!picks.length) return null
    var items = picks.map(function (m) { return mkItem(m, null, {}) })
    var run = {
      id: uid('r'), mode: mode, startedAt: Date.now(), items: items,
      idx: 0, flipped: false, planId: planId, shownAt: Date.now()
    }
    var s = runGet(ctx)
    if (s) { /* 覆盖旧草稿前不再询问：草稿只是"进行中"，不会丢已完成的会话 */ }
    runSave(ctx, run)
    return run
  }

  /** 给当前题打分；同时把 Store 的 reviewedAt / needRetell 写回去 */
  function gradeRunItem(ctx, S, ok) {
    var r = S.run
    if (!r) return false
    var it = r.items[r.idx]
    if (!it) return false
    if (it.ok !== null) return false
    it.ok = !!ok
    it.ms = Math.max(0, Date.now() - r.shownAt)
    it.at = Date.now()
    var m = findMistakeById(S, it.mistakeId)
    if (m) writeBack(ctx, m, !!ok)
    r.flipped = true
    runSave(ctx, r)
    return true
  }

  function findMistakeById(S, id) {
    var needle = String(id == null ? '' : id)
    var hit = null
    ;(S.all || []).forEach(function (m) {
      if (String(m.id == null ? '' : m.id) === needle) hit = m
    })
    return hit
  }

  /** 把当前题的 why/how 存成笔记实体（幂等：同一题同一场只建一条） */
  function saveItemNote(ctx, S, silent) {
    var r = S.run
    if (!r) return null
    var it = r.items[r.idx]
    if (!it) return null
    var why = flat(it.why), how = flat(it.how)
    if (!why && !how) {
      if (!silent) toast(ctx, '写一句为什么忘或下次怎么记，再存', 'warn')
      return null
    }
    var notes = notesGet(ctx)
    var existing = it.noteId ? findNote(notes, it.noteId) : null
    var now = Date.now()
    var n = normNote({
      id: existing ? existing.id : uid('n'),
      mistakeId: it.mistakeId,
      stem: it.stem,
      why: why,
      how: how,
      tags: it.tags || [],
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      sessionId: r.id
    })
    if (!n) return null
    notesSave(ctx, upsertNote(notes, n))
    it.noteId = n.id
    it.selfNote = noteSelfText(n)
    runSave(ctx, r)
    if (!silent) toast(ctx, existing ? '笔记已更新' : '已存为遗忘笔记', 'success')
    return n
  }

  function finishRun(ctx, S, early) {
    var r = S.run
    if (!r) return null
    var graded = r.items.filter(function (it) { return it.ok !== null })
    if (!graded.length) {
      runClear(ctx)
      S.run = null
      toast(ctx, '这一场还没有自评过任何题，不算一次训练', 'warn')
      return null
    }
    var remain = r.items.length - graded.length
    var partial = !!early || remain > 0
    var now = Date.now()
    var s = mkSession(r.mode, graded, {
      startedAt: r.startedAt, endedAt: now, partial: partial, planId: r.planId
    })
    if (!s) { runClear(ctx); S.run = null; return null }
    appendSession(ctx, s)
    if (r.planId) planAddRound(ctx, r.planId)
    recordDaily(ctx, true)
    runClear(ctx)
    S.run = null
    S.lastSessionId = s.id
    return s
  }

  function planAddRound(ctx, planId) {
    var plans = plansGet(ctx)
    var p = findPlan(plans, planId)
    if (!p) return null
    p.done = clamp(p.done + 1, 0, p.rounds, 0)
    p.updatedAt = Date.now()
    if (p.done >= p.rounds) p.status = 'done'
    plansSave(ctx, plans.map(function (x) { return x.id === p.id ? p : x }))
    return p
  }

  /* ══════════════ 11. 派生状态 ══════════════ */

  var VIEWS_KEYS = ['train', 'history', 'notes', 'plans', 'queue', 'data', 'config']

  function stateOf(ctx) {
    var v = keepGet(ctx, K_LAST_VIEW, 'train')
    var S = {
      root: null,
      cfg: cfgGet(ctx),
      view: VIEWS_KEYS.indexOf(v) >= 0 ? v : 'train',
      viewFilter: filterOf(ctx),
      subject: subjectOf(ctx),
      sort: 'oldest',
      hq: '', hmode: 'all', hsort: 'newest', hpage: 0, hsel: '',
      nq: '', ntag: '全部', nsort: 'new', nedit: null,
      pq: '', pstatus: 'all',
      qOpen: {},
      run: null,
      lastSessionId: '',
      all: [], dueList: [], subjects: [], hist: [], daily: [], sessions: [], notes: [], plans: [],
      fails: {}, insights: [], st7: null, weak: [],
      diag: diagGet(ctx), diagBusy: false, diagErr: ''
    }
    S.run = runGet(ctx)
    return refresh(S, ctx)
  }

  function refresh(S, ctx) {
    S.cfg = cfgGet(ctx)
    S.all = mistakesOf(ctx)
    S.dueList = dueOf(S.all)
    S.subjects = subjectsOf(S.all)
    S.sessions = sessionsGet(ctx)
    S.notes = notesGet(ctx)
    S.plans = plansGet(ctx)
    S.hist = histGet(ctx)
    S.daily = dailyGet(ctx)
    S.fails = failureMap(S.hist)
    S.insights = insightsOf(S)
    S.st7 = statsOf(S.hist, 7)
    S.weak = weakList(S.fails, S.cfg.weakTimes)
    return S
  }

  function setView(ctx, S, v) {
    if (VIEWS_KEYS.indexOf(v) < 0) return
    S.view = v
    keepSet(ctx, K_LAST_VIEW, v)
  }

  /* ══════════════ 12. 视图：训练台 ══════════════ */

  function viewTrain(ctx, S) {
    if (S.run) return viewRun(ctx, S)
    if (S.lastSessionId) {
      var s = findSession(S.sessions, S.lastSessionId)
      if (s) return viewResult(ctx, S, s)
      S.lastSessionId = ''
    }
    return viewStart(ctx, S)
  }

  function viewStart(ctx, S) {
    var cfg = S.cfg
    var due = S.dueList
    var out = []
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpBrain', '练') + ' 回忆训练</h3>'
      + '<p>一场训练 = 一个可以回看的会话：逐题先自己想，翻开答案再自评；没记住的题顺手写下"为什么忘 / 下次怎么记"。'
      + '当前待唤醒 <b>' + due.length + '</b> 道，错题总数 <b>' + S.all.length + '</b> 道。</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpi('待唤醒', String(due.length), '道')
      + kpi('训练会话', String(S.sessions.length), '场')
      + kpi('记住率', S.st7.all ? S.st7.rate + '%' : '—', '近 7 天')
      + kpi('遗忘笔记', String(S.notes.length), '条') + '</div>')

    if (!due.length) {
      out.push('<div class="' + NS + 'card"><h4>' + I('clock', '时') + ' 现在没有待唤醒的题</h4>'
        + '<p class="' + NS + 'empty" style="text-align:left;padding:0">'
        + (S.all.length
          ? '错题本里 ' + S.all.length + ' 道都标记为已记住。想主动加练，可以去「待唤醒队列」切到「全部」，'
            + '或在「强化包」里对反复错的题再练一轮。'
          : '错题本还是空的。先到错题本记几道题，这里才有可练的内容。')
        + '</p><div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="tab" data-v="queue">去待唤醒队列</button>'
        + '<button class="' + NS + 'btn" data-act="tab" data-v="plans">看强化包</button></div></div>')
      return out.join('')
    }

    out.push('<div class="' + NS + 'grid3">')
    /* ① 待唤醒 */
    out.push('<div class="' + NS + 'src"><b>' + I('list', '列') + ' 按待唤醒队列</b>'
      + '<p>从最久没回顾的开始，取前 ' + cfg.sessionSize + ' 道。这是和 21:00 提醒同一份口径。</p>'
      + '<div class="' + NS + 'acts" style="margin-top:auto">'
      + '<button class="' + NS + 'btn pri" data-act="run-start" data-v="due">开始训练</button></div></div>')
    /* ② 按科目 */
    out.push('<div class="' + NS + 'src"><b>' + I('layers', '科') + ' 按科目</b>'
      + '<p>只练某一个科目，仍是待唤醒优先。当前科目：' + esc(S.subject) + '。</p>'
      + '<div class="' + NS + 'chips">'
      + ['全部'].concat(S.subjects).slice(0, 8).map(function (s) {
        return '<button class="' + NS + 'chip' + (S.subject === s ? ' on' : '') + '" data-act="subject" data-v="' + esc(s) + '">'
          + esc(s) + '</button>'
      }).join('') + '</div>'
      + '<div class="' + NS + 'acts" style="margin-top:auto">'
      + '<button class="' + NS + 'btn" data-act="run-start" data-v="subject">开始（' + esc(S.subject) + '）</button></div></div>')
    /* ③ 按时长 */
    out.push('<div class="' + NS + 'src"><b>' + I('clock', '时') + ' 按时长</b>'
      + '<p>每题按 75 秒估。10 分钟约 ' + timeCountText(10) + '，30 分钟约 ' + timeCountText(30) + '。</p>'
      + '<div class="' + NS + 'chips">'
      + [10, 20, 30].map(function (m) {
        return '<button class="' + NS + 'chip' + (num(S.minutes, 10) === m ? ' on' : '') + '" data-act="minutes" data-v="' + m + '">'
          + m + ' 分钟</button>'
      }).join('') + '</div>'
      + '<div class="' + NS + 'acts" style="margin-top:auto">'
      + '<button class="' + NS + 'btn" data-act="run-start" data-v="time">开始（' + num(S.minutes, 10) + ' 分钟）</button></div></div>')
    out.push('</div>')

    var last = S.sessions[0]
    out.push('<div class="' + NS + 'grid2">')
    out.push('<section class="' + NS + 'card"><h4>' + I('eye', '看') + ' 上一场</h4>'
      + (last ? '<div class="' + NS + 'row"><span>' + esc(timeText(last.startedAt)) + ' · ' + esc(MODE_LABEL[last.mode]) + '</span>'
        + '<b>' + last.stats.ok + ' / ' + last.stats.total + ' 记住</b></div>'
        + '<p class="' + NS + 'empty" style="text-align:left;padding:8px 0 0;font-size:11.5px">'
        + '用时 ' + esc(durText(last.endedAt - last.startedAt)) + (last.partial ? ' · 中途结束' : '')
        + '。去「会话历史」可以看每一题的结果和当时的笔记。</p>'
        : '<div class="' + NS + 'empty">还没有训练记录。第一场不用长，5 道就够。</div>')
      + '</section>')
    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '判') + ' 从记录里读出的判断</h4>'
      + S.insights.slice(0, 3).map(noteBox).join('') + '</section>')
    out.push('</div>')
    return out.join('')
  }
  function timeCountText(min) { return clamp(Math.round(min * 60 / 75), 2, MAX_ITEMS, 10) + ' 题' }

  function viewRun(ctx, S) {
    var r = S.run
    var it = r.items[r.idx]
    var total = r.items.length
    var graded = r.items.filter(function (x) { return x.ok !== null }).length
    var pct = Math.round(graded / total * 100)
    var out = []

    out.push('<div class="' + NS + 'run-hd">'
      + '<span>' + esc(MODE_LABEL[r.mode]) + (r.planId ? ' · 强化包' : '') + ' · 第 ' + (r.idx + 1) + ' / ' + total + ' 题</span>'
      + '<span>已自评 ' + graded + ' 题' + (it.ok === null ? ' · 本题还没自评' : '') + '</span>'
      + '</div>')
    out.push('<div class="' + NS + 'prog"><i style="width:' + pct + '%"></i></div>')

    out.push('<section class="' + NS + 'card" style="margin-top:10px">')
    out.push('<div class="' + NS + 'meta">'
      + '<span class="' + NS + 'tag">' + esc(it.subject) + '</span>'
      + '<span class="' + NS + 'tag">' + esc(MODE_LABEL[r.mode]) + '</span>'
      + (r.planId ? '<span class="' + NS + 'tag acc">强化包第 ' + planDoneText(S, r.planId) + ' 轮</span>' : '')
      + '</div>')
    out.push('<div class="' + NS + 'stem">' + esc(it.stem) + '</div>')
    if (it.options && it.options.length) {
      out.push('<div class="' + NS + 'opts">' + it.options.map(function (o, i) {
        return '<div>' + String.fromCharCode(65 + i) + '. ' + esc(o) + '</div>'
      }).join('') + '</div>')
    }

    if (!r.flipped && it.ok === null) {
      out.push('<div class="' + NS + 'hint">' + I('cpBrain', '想')
        + ' 先自己想一遍：思路、答案、最容易错的那一步。想过了再翻答案 —— 先看答案会骗过自己。</div>')
      out.push('<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="run-flip">' + I('eye', '翻') + ' 翻开答案</button>'
        + '<button class="' + NS + 'btn" data-act="run-end">结束这场</button></div>')
    } else {
      out.push('<div class="' + NS + 'ans"><b>答案：</b>' + esc(it.answer || '—')
        + (it.solution ? '<br><b>解析：</b>' + esc(it.solution) : '')
        + '</div>')
      if (it.ok === null) {
        out.push('<div class="' + NS + 'acts"><span style="font-size:11.5px;color:var(--text-secondary)">对照后如实自评：</span>'
          + '<button class="' + NS + 'btn ok" data-act="run-ok">' + I('cpCheck', '记') + ' 记住了</button>'
          + '<button class="' + NS + 'btn no" data-act="run-no">' + I('cpCross', '忘') + ' 没记住</button>'
          + '<button class="' + NS + 'btn" data-act="run-flip">收起答案</button>'
          + '<button class="' + NS + 'btn" data-act="run-end">结束这场</button></div>')
      } else {
        out.push('<div class="' + NS + 'note ' + (it.ok ? 'good' : 'warn') + '" style="margin-top:11px"><div><b>'
          + (it.ok ? '这一题记住了' : '这一题没记住') + '</b>用时 ' + esc(durText(it.ms))
          + (it.ok ? '。它会按间隔更晚再来。' : '。它会打上"待重述"，明天的队列里排前面。') + '</div></div>')

        if (!it.ok && S.cfg.notePrompt) {
          out.push('<div class="' + NS + 'notebox">'
            + '<div class="hd">' + (it.noteId ? '这条笔记已存进「遗忘笔记」，还能继续改' : '写一句为什么忘 / 下次怎么记（可跳过）') + '</div>'
            + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="run-why" placeholder="为什么忘：概念没立住 / 步骤漏了 / 看错条件 / 公式记混…">'
            + esc(it.why || '') + '</textarea>'
            + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="run-how" placeholder="下次怎么记：先写公式再代数 / 圈出单位 / 先判断单调性…">'
            + esc(it.how || '') + '</textarea>'
            + '<input class="' + NS + 'inp" data-act="run-tags" value="' + esc((it.tags || []).join(' ')) + '" placeholder="标签，空格分隔（最多 ' + MAX_TAGS + ' 个）" style="width:100%">'
            + '<div class="' + NS + 'acts">'
            + '<button class="' + NS + 'btn" data-act="run-note-save">存为遗忘笔记</button>'
            + '<span style="font-size:11px;color:var(--text-secondary)">不写也能继续；写了就会出现在「遗忘笔记」里</span></div></div>')
        }

        out.push('<div class="' + NS + 'acts" style="margin-top:12px">'
          + '<button class="' + NS + 'btn pri" data-act="run-next">'
          + (r.idx >= total - 1 ? '完成这场' : '下一题') + '</button>'
          + '<button class="' + NS + 'btn" data-act="run-end">提前结束</button></div>')
      }
    }
    out.push('</section>')
    return out.join('')
  }

  function planDoneText(S, planId) {
    var p = findPlan(S.plans, planId)
    return p ? String(Math.min(p.rounds, p.done + 1)) : '—'
  }

  function viewResult(ctx, S, s) {
    var out = []
    var pct = sessionRate(s)
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpCheck', '完') + ' 这一场结束了</h3>'
      + '<p>' + esc(timeText(s.startedAt)) + ' 开始，用时 ' + esc(durText(s.endedAt - s.startedAt))
      + '。' + (s.partial ? '中途结束，只统计已自评的题。' : '全部题目都自评完了。') + '</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpi('本场题数', String(s.stats.total), '题')
      + kpi('记住了', String(s.stats.ok), '题')
      + kpi('没记住', String(s.stats.fail), '题')
      + kpi('记住率', pct + '%', s.mode === 'plan' ? '强化包' : '本场') + '</div>')
    out.push(sessionDetail(ctx, S, s))
    out.push('<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="run-again">用同样的题再练一场</button>'
      + '<button class="' + NS + 'btn" data-act="tab" data-v="history">看会话历史</button>'
      + '<button class="' + NS + 'btn" data-act="run-dismiss">回到训练台</button></div>')
    return out.join('')
  }

  function sessionDetail(ctx, S, s) {
    var out = []
    var rows = s.items.map(function (it, i) {
      var note = it.noteId ? findNote(S.notes, it.noteId) : null
      var noteText = note ? noteSelfText(note) : flat(it.selfNote)
      return '<tr>'
        + '<td>' + (i + 1) + '</td>'
        + '<td>' + esc(trunc(it.stem, 64)) + '</td>'
        + '<td style="white-space:nowrap;color:' + (it.ok ? 'var(--ok,#2e9e5b)' : 'var(--danger,#d9534f)') + '">'
        + (it.ok ? '记住了' : '没记住') + '</td>'
        + '<td style="white-space:nowrap">' + esc(durText(it.ms)) + '</td>'
        + '<td>' + (noteText ? esc(trunc(noteText, 70)) : '<span style="color:var(--text-secondary)">—</span>') + '</td>'
        + '</tr>'
    }).join('')
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('list', '细') + ' 单场明细</h4><span class="' + NS + 'tag">' + esc(MODE_LABEL[s.mode]) + '</span></div>'
      + '<table class="' + NS + 'table"><thead><tr><th>#</th><th>题目</th><th>结果</th><th>用时</th><th>笔记</th></tr></thead>'
      + '<tbody>' + rows + '</tbody></table></section>')
    return out.join('')
  }

  /* ══════════════ 13. 视图：会话历史 ══════════════ */

  function filteredSessions(S) {
    var q = flat(S.hq).toLowerCase()
    var out = S.sessions.filter(function (s) {
      if (S.hmode !== 'all' && s.mode !== S.hmode) return false
      if (!q) return true
      var hay = s.items.map(function (it) { return it.stem }).join(' ')
      return hay.toLowerCase().indexOf(q) >= 0
    })
    if (S.hsort === 'oldest') out.sort(function (a, b) { return a.startedAt - b.startedAt })
    else if (S.hsort === 'rate') out.sort(function (a, b) { return sessionRate(b) - sessionRate(a) })
    else out.sort(function (a, b) { return b.startedAt - a.startedAt })
    return out
  }

  function viewHistory(ctx, S) {
    var out = []
    var all = S.sessions
    var items = 0, ok = 0
    all.forEach(function (s) { items += s.stats.total; ok += s.stats.ok })
    out.push('<div class="' + NS + 'hero"><h3>' + I('barChart', '史') + ' 会话历史</h3>'
      + '<p>每一场训练都在这里：哪天练的、练了哪些题、每题记住没记住、用了多久。'
      + '数字全部从会话本身算，不存在"另一份统计"。</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpi('会话', String(all.length), '场')
      + kpi('训练题次', String(items), '次')
      + kpi('总体记住率', items ? rate(ok, items) + '%' : '—', '全部')
      + kpi('中途结束', String(all.filter(function (s) { return s.partial }).length), '场') + '</div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="hq" placeholder="搜题干关键词" value="' + esc(S.hq) + '" style="flex:1;min-width:160px">'
      + '<select class="' + NS + 'inp" data-act="hmode">'
      + [['all', '全部来源']].concat(Object.keys(MODE_LABEL).map(function (k) { return [k, MODE_LABEL[k]] }))
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.hmode === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '<select class="' + NS + 'inp" data-act="hsort">'
      + [['newest', '最近在前'], ['oldest', '最早在前'], ['rate', '记住率高的在前']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.hsort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select></div>')
    out.push('<div data-region="list">' + historyList(ctx, S) + '</div>')
    out.push('</section>')

    out.push(sessionTrendCard(S))
    return out.join('')
  }

  function historyList(ctx, S) {
    var list = filteredSessions(S)
    var size = 8
    var pages = Math.max(1, Math.ceil(list.length / size))
    var page = clamp(S.hpage, 0, pages - 1, 0)
    var slice = list.slice(page * size, page * size + size)
    var out = []
    if (!S.sessions.length) {
      return '<div class="' + NS + 'empty"><b>还没有训练会话。</b><br>'
        + '训练台开一场 5 道题的小训练，结束后这里就有第一条记录 —— 包括每题的用时和自评。</div>'
    }
    if (!list.length) {
      return '<div class="' + NS + 'empty">这个筛选下没有会话。换个关键词，或把来源切到「全部来源」。</div>'
    }
    out.push('<div style="margin-top:10px">')
    slice.forEach(function (s) {
      var pct = sessionRate(s)
      out.push('<div class="' + NS + 'item"><div class="' + NS + 'top">'
        + '<div class="' + NS + 't"><b>' + esc(timeText(s.startedAt)) + '</b> · ' + esc(MODE_LABEL[s.mode])
        + (s.partial ? ' <span class="' + NS + 'tag warn">中途结束</span>' : '')
        + (s.planId ? ' <span class="' + NS + 'tag acc">强化包</span>' : '')
        + '<br><span style="color:var(--text-secondary);font-size:11.5px">'
        + esc(trunc(s.items.map(function (it) { return it.stem }).join(' / '), 80)) + '</span></div>'
        + '<div style="text-align:right;white-space:nowrap;font-size:11px;color:var(--text-secondary)">'
        + s.stats.total + ' 题 · ' + pct + '%<br>' + esc(durText(s.endedAt - s.startedAt)) + '</div></div>')
      out.push('<div class="' + NS + 'meta" style="margin:7px 0 0">'
        + '<span class="' + NS + 'tag ok">记住 ' + s.stats.ok + '</span>'
        + '<span class="' + NS + 'tag warn">没记住 ' + s.stats.fail + '</span>'
        + (s.items.some(function (it) { return it.noteId; }) ? '<span class="' + NS + 'tag acc">有笔记</span>' : '')
        + '</div>')
      out.push('<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn sm" data-act="h-detail" data-id="' + esc(s.id) + '">'
        + (S.hsel === s.id ? '收起明细' : '看单场明细') + '</button>'
        + '<button class="' + NS + 'btn sm danger" data-act="h-del" data-id="' + esc(s.id) + '">删除这场</button>'
        + '</div>')
      if (S.hsel === s.id) out.push(sessionDetail(ctx, S, s))
      out.push('</div>')
    })
    out.push('</div>')
    if (pages > 1) {
      out.push('<div class="' + NS + 'pager">'
        + '<button class="' + NS + 'btn sm" data-act="hpage" data-v="-1"' + (page === 0 ? ' disabled' : '') + '>上一页</button>'
        + '<span>' + (page + 1) + ' / ' + pages + '（共 ' + list.length + ' 场）</span>'
        + '<button class="' + NS + 'btn sm" data-act="hpage" data-v="1"' + (page >= pages - 1 ? ' disabled' : '') + '>下一页</button>'
        + '</div>')
    }
    return out.join('')
  }

  /** 趋势：只在会话本身够多时给结论；不足就明说不足，不用 0 去画一条假线 */
  function sessionTrendCard(S) {
    var list = S.sessions.filter(function (s) { return s.stats.total > 0 }).slice(0, 10).reverse()
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('barChart', '势') + ' 记住率变化</h4><span style="font-size:11px;color:var(--text-secondary)">最近 ' + list.length + ' 场（有题目的）</span></div>')
    if (list.length < 3) {
      out.push('<div class="' + NS + 'empty">只有 ' + list.length + ' 场有记录的会话，画不出趋势。'
        + '至少 3 场再看变化 —— 在此之前这里不编一条"看起来在进步"的线。</div></section>')
      return out.join('')
    }
    out.push('<div class="' + NS + 'chart">' + list.map(function (s) {
      var pct = sessionRate(s)
      var h = Math.max(4, Math.round(pct / 100 * 88))
      return '<div class="' + NS + 'col" title="' + esc(timeText(s.startedAt) + ' · ' + s.stats.ok + '/' + s.stats.total + ' 记住') + '">'
        + '<i class="ok" style="height:' + h + 'px"></i>'
        + '<em>' + esc(dkey(s.startedAt).slice(5)) + '</em></div>'
    }).join('') + '</div>')
    out.push('<div class="' + NS + 'legend"><span><i style="background:var(--ok,#2e9e5b)"></i>该场记住率</span></div>')

    if (list.length >= 4) {
      var half = Math.floor(list.length / 2)
      var head = list.slice(0, half), tail = list.slice(half)
      var ho = 0, ha = 0, to = 0, ta = 0
      head.forEach(function (s) { ho += s.stats.ok; ha += s.stats.total })
      tail.forEach(function (s) { to += s.stats.ok; ta += s.stats.total })
      var delta = rate(to, ta) - rate(ho, ha)
      var dir = delta >= 5 ? '在回升' : (delta <= -5 ? '在下降' : '基本持平')
      out.push('<div class="' + NS + 'note ' + (delta <= -5 ? 'warn' : (delta >= 5 ? 'good' : 'info')) + '" style="margin-top:10px">'
        + '<div><b>前 ' + half + ' 场 ' + rate(ho, ha) + '% · 后 ' + (list.length - half) + ' 场 ' + rate(to, ta) + '%</b>'
        + '记住率' + dir + '（' + (delta >= 0 ? '+' : '') + delta + ' 个百分点）。'
        + '这是会话之间的比较，不是记忆曲线，也不等同于"以后一定记得住"。</div></div>')
    } else {
      out.push('<p class="' + NS + 'empty" style="font-size:11.5px;padding:8px 0 0;text-align:left">'
        + '还不够 4 场，暂不比较前后半段。再练一场就能看出方向。</p>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 14. 视图：遗忘笔记 ══════════════ */

  function viewNotes(ctx, S) {
    var out = []
    var n = S.notes
    var links = {}
    n.forEach(function (x) { if (x.mistakeId) links[x.mistakeId] = 1 })
    var week = n.filter(function (x) { return dayDiff(dkey(x.createdAt), dkey()) <= 7 }).length
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpPencil', '记') + ' 遗忘笔记</h3>'
      + '<p>不是抄答案，是记"为什么忘、下次怎么记"。训练里没记住时会顺手写，也可以在这里补、改、删。'
      + '笔记和会话解耦：改笔记不会改历史会话的记录，删会话也不会删笔记。</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpi('笔记', String(n.length), '条')
      + kpi('关联题目', String(Object.keys(links).length), '道')
      + kpi('近 7 天新增', String(week), '条')
      + kpi('待唤醒', String(S.dueList.length), '道') + '</div>')

    if (S.nedit) out.push(noteEditor(ctx, S))

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="nq" placeholder="搜题干 / 为什么忘 / 怎么记 / 标签" value="' + esc(S.nq) + '" style="flex:1;min-width:180px">'
      + '<select class="' + NS + 'inp" data-act="nsort">'
      + [['new', '最近写的在前'], ['old', '最早写的在前']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.nsort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '<button class="' + NS + 'btn pri" data-act="n-new">' + I('cpPlus', '+') + ' 新建笔记</button></div>')
    out.push('<div class="' + NS + 'chips" style="margin-bottom:10px">'
      + noteTags(S).map(function (t) {
        return '<button class="' + NS + 'chip' + (S.ntag === t ? ' on' : '') + '" data-act="ntag" data-v="' + esc(t) + '">'
          + esc(t) + '</button>'
      }).join('') + '</div>')
    out.push('<div data-region="list">' + notesList(ctx, S) + '</div>')
    out.push('</section>')
    return out.join('')
  }

  function noteTags(S) {
    var map = {}, out = ['全部']
    ;(S.notes || []).forEach(function (n) {
      ;(n.tags || []).forEach(function (t) { if (!map[t]) { map[t] = 1; out.push(t) } })
    })
    return out.slice(0, 13)
  }
  function filteredNotes(S) {
    var q = flat(S.nq).toLowerCase()
    var out = S.notes.filter(function (n) {
      if (S.ntag !== '全部' && (n.tags || []).indexOf(S.ntag) < 0) return false
      if (!q) return true
      return (n.stem + ' ' + n.why + ' ' + n.how + ' ' + n.tags.join(' ')).toLowerCase().indexOf(q) >= 0
    })
    if (S.nsort === 'old') out.sort(function (a, b) { return a.createdAt - b.createdAt })
    else out.sort(function (a, b) { return b.createdAt - a.createdAt })
    return out
  }
  function notesList(ctx, S) {
    var list = filteredNotes(S)
    if (!S.notes.length) {
      return '<div class="' + NS + 'empty"><b>还没有遗忘笔记。</b><br>'
        + '训练里点「没记住」会给出输入框：写下这一题为什么忘、下次怎么记。'
        + '也可以点上面「新建笔记」手写一条。</div>'
    }
    if (!list.length) return '<div class="' + NS + 'empty">这个筛选下没有笔记。换个关键词或标签。</div>'
    return '<div>' + list.map(function (n) {
      return '<div class="' + NS + 'item"><div class="' + NS + 'top">'
        + '<div class="' + NS + 't">' + esc(trunc(n.stem, 90)) + '</div>'
        + '<div style="white-space:nowrap;font-size:11px;color:var(--text-secondary)">' + esc(dkey(n.createdAt)) + '</div></div>'
        + (n.why ? '<div class="' + NS + 'note warn" style="margin:7px 0 0"><div><b>为什么忘</b>' + esc(n.why) + '</div></div>' : '')
        + (n.how ? '<div class="' + NS + 'note good" style="margin:6px 0 0"><div><b>下次怎么记</b>' + esc(n.how) + '</div></div>' : '')
        + '<div class="' + NS + 'meta" style="margin:7px 0 0">'
        + (n.tags || []).map(function (t) { return '<span class="' + NS + 'tag">' + esc(t) + '</span>' }).join('')
        + (n.updatedAt > n.createdAt ? '<span class="' + NS + 'tag">改于 ' + esc(dkey(n.updatedAt)) + '</span>' : '')
        + '</div>'
        + '<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn sm" data-act="n-edit" data-id="' + esc(n.id) + '">编辑</button>'
        + '<button class="' + NS + 'btn sm danger" data-act="n-del" data-id="' + esc(n.id) + '">删除</button>'
        + '</div></div>'
    }).join('') + '</div>'
  }

  function noteEditor(ctx, S) {
    var d = S.nedit || {}
    var isNew = !d.id
    var tags = Array.isArray(d.tags) ? d.tags : []
    return '<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('cpPencil', '编') + ' ' + (isNew ? '新建笔记' : '编辑笔记') + '</h4>'
      + '<span class="' + NS + 'tag">' + (isNew ? '不会关联历史会话' : '改的是笔记，不改会话快照') + '</span></div>'
      + '<div class="' + NS + 'field"><label>对应题目（可留空）</label>'
      + '<input class="' + NS + 'inp" data-act="n-stem" value="' + esc(d.stem || '') + '" placeholder="题干摘要" style="flex:1;max-width:420px"></div>'
      + '<div style="margin-top:10px;font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">为什么忘</div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="n-why" placeholder="概念没立住 / 步骤漏了 / 看错条件…">' + esc(d.why || '') + '</textarea>'
      + '<div style="margin-top:9px;font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">下次怎么记</div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="n-how" placeholder="先写公式再代数 / 圈出单位 / 先判断单调性…">' + esc(d.how || '') + '</textarea>'
      + '<div class="' + NS + 'field" style="margin-top:9px"><label>标签（空格分隔，最多 ' + MAX_TAGS + ' 个）</label>'
      + '<input class="' + NS + 'inp" data-act="n-tags" value="' + esc(tags.join(' ')) + '" style="width:220px"></div>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="n-save">保存</button>'
      + '<button class="' + NS + 'btn" data-act="n-cancel">取消</button>'
      + (isNew ? '' : '<button class="' + NS + 'btn danger" data-act="n-del" data-id="' + esc(d.id) + '">删除这条</button>')
      + '</div>'
      + (isNew ? '<p class="' + NS + 'empty" style="text-align:left;font-size:11px;padding:8px 0 0">'
        + '笔记至少要有"为什么忘"或"下次怎么记"其中之一，否则不保存 —— 空笔记除了占用列表没有意义。</p>' : '')
      + '</section>'
  }

  /* ══════════════ 15. 视图：强化包 ══════════════ */

  /**
   * 建包候选：优先"反复没记住"（达到 weakTimes），不足时补最近一场没记住的题。
   * 后者只有 1 次没记住，不算"反复" —— 界面上会如实标注，不冒充阈值判定。
   */
  function planPool(S) {
    var out = [], seen = {}
    function add(id, stem, miss, src) {
      var key = String(id || '')
      if (!key || seen[key]) return
      if (!findMistakeById(S, key)) return
      seen[key] = 1
      out.push({ id: key, stem: stem, miss: miss, src: src })
    }
    S.weak.forEach(function (r) {
      if (r.id && r.id.indexOf('stem:') === 0) return
      add(r.id, r.stem, r.miss, 'weak')
    })
    var last = S.sessions[0]
    if (last && out.length < 3) {
      last.items.forEach(function (it) {
        if (it.ok === false) add(it.mistakeId, it.stem, 1, 'last')
      })
    }
    return out.slice(0, 12)
  }

  function viewPlans(ctx, S) {
    var out = []
    var active = S.plans.filter(function (p) { return p.status === 'active' })
    var done = S.plans.filter(function (p) { return p.status !== 'active' })
    var pool = planPool(S)
    var repeated = pool.filter(function (x) { return x.src === 'weak' }).length
    out.push('<div class="' + NS + 'hero"><h3>' + I('layers', '包') + ' 强化包</h3>'
      + '<p>把反复没记住的题打成一个小包，按轮次练：练一轮打一次勾，达到轮数就归档。'
      + '强化包只是一个"题目清单 + 进度"，练的仍然是同一批 Store 里的题，自评仍写 reviewedAt / needRetell。</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpi('进行中', String(active.length), '个')
      + kpi('已完成', String(done.length), '个')
      + kpi('反复没记住', String(S.weak.length), '道')
      + kpi('阈值', String(S.cfg.weakTimes), '次（设置可调）') + '</div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('cpPlus', '+') + ' 建一个强化包</h4>'
      + '<span style="font-size:11px;color:var(--text-secondary)">候选 ' + pool.length + ' 题'
      + (repeated ? '（其中 ' + repeated + ' 题达到反复阈值）' : '') + '</span></div>')
    if (!pool.length) {
      out.push('<div class="' + NS + 'empty">' + (S.hist.length < 1
        ? '还没有任何自评记录，先练一场。'
        : '没有可打包的题：既没有累计忘到 ' + S.cfg.weakTimes + ' 次的，最近一场也没有没记住的。') + '</div>')
    } else {
      out.push('<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 8px">'
        + '会取 ' + pool.length + ' 道：'
        + esc(trunc(pool.slice(0, 5).map(function (r) { return r.stem || '（无题干）' }).join('；'), 110))
        + (pool.length > 5 ? ' 等' : '') + '。'
        + (repeated < pool.length ? '未达阈值的题标了"最近没记住"，凑不满时才会带进来。' : '')
        + '</p>')
      out.push('<div class="' + NS + 'chips" style="margin-bottom:8px">'
        + pool.map(function (r) {
          return '<span class="' + NS + 'tag ' + (r.src === 'weak' ? 'warn' : '') + '">'
            + esc(trunc(r.stem, 18)) + ' · ' + (r.src === 'weak' ? '忘 ' + r.miss + ' 次' : '最近没记住') + '</span>'
        }).join('') + '</div>')
      out.push('<div class="' + NS + 'bar">'
        + '<label style="font-size:11.5px;color:var(--text-secondary)">轮数</label>'
        + [3, 5].map(function (n) {
          return '<button class="' + NS + 'btn sm' + (num(S.planRounds, 3) === n ? ' pri' : '') + '" data-act="p-rounds" data-v="' + n + '">' + n + ' 轮</button>'
        }).join('')
        + '<button class="' + NS + 'btn pri" data-act="p-create">建包</button></div>')
    }
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>我的强化包</h4>'
      + '<select class="' + NS + 'inp" data-act="pstatus">'
      + [['all', '全部'], ['active', '进行中'], ['done', '已完成'], ['archived', '已归档']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.pstatus === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select></div>')
    out.push('<div data-region="list">' + plansList(ctx, S) + '</div>')
    out.push('</section>')
    return out.join('')
  }

  function plansList(ctx, S) {
    var list = S.plans.filter(function (p) { return S.pstatus === 'all' || p.status === S.pstatus })
    if (!S.plans.length) {
      return '<div class="' + NS + 'empty"><b>还没有强化包。</b><br>'
        + '先练几场，等某几道题开始反复错（默认忘 2 次），上面的「建包」按钮就会出现题目清单。</div>'
    }
    if (!list.length) return '<div class="' + NS + 'empty">这个状态下的包是空的。切到「全部」看看。</div>'
    return '<div>' + list.map(function (p) {
      var dots = ''
      for (var i = 0; i < p.rounds; i++) {
        dots += '<i class="' + (i < p.done ? 'done' : '') + '"></i>'
      }
      return '<div class="' + NS + 'item"><div class="' + NS + 'top">'
        + '<div class="' + NS + 't"><b>' + esc(p.title) + '</b><br>'
        + '<span style="color:var(--text-secondary);font-size:11.5px">' + p.mistakeIds.length + ' 道 · 建于 '
        + esc(p.startDay) + ' · ' + esc(PLAN_STATUS[p.status]) + '</span></div>'
        + '<div style="text-align:right;white-space:nowrap;font-size:11px;color:var(--text-secondary)">'
        + p.done + ' / ' + p.rounds + ' 轮</div></div>'
        + '<div class="' + NS + 'dots" style="margin-top:8px">' + dots + '</div>'
        + '<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn sm pri" data-act="p-train" data-id="' + esc(p.id) + '">练一轮</button>'
        + '<button class="' + NS + 'btn sm" data-act="p-check" data-id="' + esc(p.id) + '"'
        + (p.status === 'done' || p.done >= p.rounds ? ' disabled' : '') + '>本轮已练（打勾）</button>'
        + (p.status === 'active' ? '<button class="' + NS + 'btn sm" data-act="p-archive" data-id="' + esc(p.id) + '">归档</button>' : '')
        + '<button class="' + NS + 'btn sm danger" data-act="p-del" data-id="' + esc(p.id) + '">删除</button>'
        + '</div></div>'
    }).join('') + '</div>'
  }

  /* ══════════════ 16. 视图：待唤醒队列 ══════════════ */

  function viewQueue(ctx, S) {
    var out = []
    var items = shownOf(S.all, S.viewFilter)
    if (S.subject !== '全部') items = items.filter(function (m) { return subjectOfMistake(m) === S.subject })
    if (S.sort === 'weak') {
      items = items.slice().sort(function (a, b) {
        var ra = S.fails[String(a.id == null ? '' : a.id)] || { miss: 0 }
        var rb = S.fails[String(b.id == null ? '' : b.id)] || { miss: 0 }
        if (rb.miss !== ra.miss) return rb.miss - ra.miss
        return String(a.reviewedAt || a.createdAt || '').localeCompare(String(b.reviewedAt || b.createdAt || ''))
      })
    }
    out.push('<div class="' + NS + 'hero"><h3>' + I('list', '列') + ' 待唤醒队列</h3>'
      + '<p>和 21:00 提醒同一份口径：没有 reviewedAt 或打了 needRetell 的题。'
      + '这里的「记住了 / 没记住」会写回 reviewedAt / needRetell，并记成一场单题会话。</p></div>')
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>筛选</h4>'
      + '<span style="font-size:11px;color:var(--text-secondary)">显示 ' + items.length + ' / ' + S.all.length + ' 道</span></div>')
    out.push('<div style="font-size:11px;color:var(--text-secondary);margin-bottom:6px">状态</div>')
    out.push('<div class="' + NS + 'chips">'
      + ['due', 'all', 'done'].map(function (f) {
        return '<button class="' + NS + 'chip' + (S.viewFilter === f ? ' on' : '') + '" data-act="filter" data-v="' + f + '">'
          + esc(FILTER_LABEL[f]) + '</button>'
      }).join('') + '</div>')
    out.push('<div style="font-size:11px;color:var(--text-secondary);margin:10px 0 6px">科目</div>')
    out.push('<div class="' + NS + 'chips">'
      + ['全部'].concat(S.subjects).map(function (s) {
        return '<button class="' + NS + 'chip' + (S.subject === s ? ' on' : '') + '" data-act="subject" data-v="' + esc(s) + '">'
          + esc(s) + '</button>'
      }).join('') + '</div>')
    out.push('<div class="' + NS + 'acts" style="margin-top:10px">'
      + '<button class="' + NS + 'btn' + (S.sort === 'oldest' ? ' pri' : '') + '" data-act="sort" data-v="oldest">按最久未回顾</button>'
      + '<button class="' + NS + 'btn' + (S.sort === 'weak' ? ' pri' : '') + '" data-act="sort" data-v="weak">按忘得最多</button>'
      + '<button class="' + NS + 'btn" data-act="tab" data-v="train">用这些题开一场训练</button></div>')
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><h4>题目</h4>')
    if (!items.length) {
      out.push('<div class="' + NS + 'empty">这个筛选下暂时没有题。切到「全部」或「已记住」看看。</div>')
    } else {
      items.slice(0, 40).forEach(function (m, i) {
        var id = String(m.id == null ? '' : m.id)
        var rec = S.fails[id] || { miss: 0, ok: 0 }
        var opened = !!S.qOpen[id]
        out.push('<div class="' + NS + 'item"><div class="' + NS + 'top"><div class="' + NS + 't">'
          + '<b>' + (i + 1) + '.</b> ' + esc(trunc(m.stem || m.desc || '', 110))
          + (Array.isArray(m.options) && m.options.length
            ? '<br><span style="color:var(--text-secondary);font-size:11.5px">' + esc(m.options.join(' / ')) + '</span>' : '')
          + '</div><div style="text-align:right;white-space:nowrap;font-size:11px;color:var(--text-secondary)">'
          + esc(subjectOfMistake(m)) + '<br>' + esc(agoText(m.reviewedAt)) + '</div></div>')
        out.push('<div class="' + NS + 'meta" style="margin:7px 0 0">'
          + '<span class="' + NS + 'tag">' + esc(isDue(m) ? '待唤醒' : '已记住') + '</span>'
          + (rec.miss ? '<span class="' + NS + 'tag warn">忘过 ' + rec.miss + ' 次</span>' : '')
          + (rec.ok ? '<span class="' + NS + 'tag">记住过 ' + rec.ok + ' 次</span>' : '') + '</div>')
        out.push('<div class="' + NS + 'acts"><button class="' + NS + 'btn" data-act="q-open" data-id="' + esc(id) + '">'
          + I('eye', '翻') + ' ' + (opened ? '收起答案' : '先看题干再翻答案') + '</button>'
          + (opened ? '<button class="' + NS + 'btn ok" data-act="q-ok" data-id="' + esc(id) + '">记住了</button>'
            + '<button class="' + NS + 'btn no" data-act="q-no" data-id="' + esc(id) + '">没记住</button>' : '')
          + '</div>')
        if (opened) {
          out.push('<div class="' + NS + 'ans" style="margin-top:9px;border-top:1px dashed var(--line);padding-top:9px;font-size:12px;line-height:1.8;color:var(--text-secondary)">'
            + '<b>答案：</b>' + esc(m.answer == null ? '—' : m.answer)
            + (m.solution ? '<br><b>解析：</b>' + esc(m.solution) : '') + '</div>')
        }
        out.push('</div>')
      })
      if (items.length > 40) out.push('<p class="' + NS + 'empty" style="font-size:11px">只显示前 40 道，其余可用筛选继续缩小范围。</p>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 17. 视图：数据与诊断 ══════════════ */

  function viewData(ctx, S) {
    var out = []
    var totalItems = 0
    S.sessions.forEach(function (s) { totalItems += s.stats.total })
    out.push('<div class="' + NS + 'hero"><h3>' + I('download', '导') + ' 数据与导出</h3>'
      + '<p>训练会话、遗忘笔记、强化包都只存在本机插件数据里，不上传、不进 Store 主集合。'
      + '导出用站点统一的下载接口；清空前建议先导一份 JSON。</p></div>')
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>导出</h4>'
      + '<span style="font-size:11px;color:var(--text-secondary)">' + S.sessions.length + ' 场 · '
      + totalItems + ' 题次 · ' + S.notes.length + ' 条笔记</span></div>'
      + '<div class="' + NS + 'acts" style="margin-top:0">'
      + '<button class="' + NS + 'btn pri" data-act="export-json">导出 JSON 快照</button>'
      + '<button class="' + NS + 'btn" data-act="export-md">导出 Markdown 报告</button></div>'
      + '<p class="' + NS + 'empty" style="font-size:11.5px;line-height:1.8;text-align:left;padding:8px 0 0">'
      + 'JSON 含会话、笔记、强化包与当前待唤醒题干；Markdown 是可直接读的训练报告。'
      + '两个文件都不含 Store 全量数据。</p></section>')

    out.push(sessionTrendCard(S))

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', 'AI') + ' 遗忘诊断</h4>'
      + diagBody(ctx, S) + '</section>')

    out.push('<section class="' + NS + 'card"><h4>危险操作</h4>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn danger" data-act="clear-sessions">清空训练历史</button>'
      + '<button class="' + NS + 'btn danger" data-act="clear-notes">清空遗忘笔记</button>'
      + '<button class="' + NS + 'btn danger" data-act="clear-plans">清空强化包</button></div>'
      + '<p class="' + NS + 'empty" style="font-size:11.5px;line-height:1.8;text-align:left;padding:8px 0 0">'
      + '只删本插件自己的数据，不改错题本里的 reviewedAt / needRetell。'
      + '每次删除都会在页面顶部给出「撤销」，但只保留最近一次。</p></section>')
    return out.join('')
  }

  function viewConfig(ctx, S) {
    var c = S.cfg
    var out = []
    out.push('<div class="' + NS + 'hero"><h3>' + I('settings', '设') + ' 设置</h3>'
      + '<p>这里只改本插件的偏好与本机数据；站点 config 的 focusOnOpen 仍是打开工具页时的默认筛选来源。</p></div>')
    out.push('<section class="' + NS + 'card"><h4>插件偏好</h4>')
    out.push('<div class="' + NS + 'field"><label>打开时默认筛选（跟随站点 focusOnOpen）</label><select data-act="cfg-focus">'
      + ['待唤醒', '全部', '已记住'].map(function (x) {
        return '<option value="' + esc(x) + '"' + (c.focusOnOpen === x ? ' selected' : '') + '>' + esc(x) + '</option>'
      }).join('') + '</select></div>')
    out.push('<div class="' + NS + 'field"><label>显示常驻面板</label>'
      + '<button class="' + NS + 'btn' + (c.showPanel ? ' pri' : '') + '" data-act="cfg-panel">'
      + (c.showPanel ? '显示' : '隐藏') + '</button></div>')
    out.push('<div class="' + NS + 'field"><label>每天自动记录待唤醒快照</label>'
      + '<button class="' + NS + 'btn' + (c.autoRecord ? ' pri' : '') + '" data-act="cfg-auto">'
      + (c.autoRecord ? '已开启' : '已关闭') + '</button></div>')
    out.push('<div class="' + NS + 'field"><label>每场默认题数</label><select data-act="cfg-size">'
      + [5, 10, 15, 20].map(function (n) {
        return '<option value="' + n + '"' + (c.sessionSize === n ? ' selected' : '') + '>' + n + ' 题</option>'
      }).join('') + '</select></div>')
    out.push('<div class="' + NS + 'field"><label>没记住时提示写笔记</label>'
      + '<button class="' + NS + 'btn' + (c.notePrompt ? ' pri' : '') + '" data-act="cfg-note">'
      + (c.notePrompt ? '提示' : '不提示') + '</button></div>')
    out.push('<div class="' + NS + 'field"><label>基础间隔（忘过 1 次时用）</label><select data-act="cfg-interval">'
      + [3, 5, 7].map(function (n) {
        return '<option value="' + n + '"' + (c.baseInterval === n ? ' selected' : '') + '>' + n + ' 天</option>'
      }).join('') + '</select></div>')
    out.push('<div class="' + NS + 'field"><label>判定"反复忘记"的次数</label><select data-act="cfg-weak">'
      + [2, 3, 4, 5].map(function (n) {
        return '<option value="' + n + '"' + (c.weakTimes === n ? ' selected' : '') + '>' + n + ' 次</option>'
      }).join('') + '</select></div>')
    out.push('</section>')
    out.push('<section class="' + NS + 'card"><h4>唤醒规则（与 21:00 定时器完全一致）</h4>'
      + '<p style="font-size:12px;line-height:1.85;color:var(--text-secondary);margin:0">'
      + '每次选 reviewedAt / createdAt 最早的一题；先自己回忆，再翻开答案；点「记住了」写入当前时间戳，'
      + '点「没记住」额外打 needRetell，明天优先再来。间隔建议只是按自评次数给的经验区间，'
      + '不是记忆算法，也不是站内真实权重。数据不足时插件会如实说不足。</p></section>')
    out.push('<section class="' + NS + 'card"><h4>兼容说明</h4>'
      + '<p style="font-size:12px;line-height:1.85;color:var(--text-secondary);margin:0">'
      + '21:00 定时器 id 与触发逻辑、查询 dm-due 的口径、快捷键 alt+m、config key focusOnOpen、'
      + '面板 id dm-due、工具 id daily-mistake-drill-page 均沿用旧版；写回字段仍是 reviewedAt / needRetell。'
      + 'v2 的 dmHistory 自评事件在首次打开时按天迁移为训练会话，旧数据不用手动处理。</p></section>')
    return out.join('')
  }

  /* ══════════════ 18. AI 遗忘诊断 ══════════════ */

  function diagGet(ctx) {
    var got = dataGet(ctx, K_DIAG, null)
    return (got && typeof got === 'object' && got.at) ? got : null
  }
  function diagSave(ctx, o) { return dataSet(ctx, K_DIAG, o) }
  function diagKey(hist, notes) {
    var n = (hist || []).length
    var last = n ? hist[n - 1] : null
    return String(num(last && last.at)).slice(0, 13) + '|' + n + '|' + (notes || []).length
  }
  function diagBody(ctx, S) {
    var r = S.diag
    var stale = r && r.key !== diagKey(S.hist, S.notes)
    var out = []
    out.push('<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">'
      + '<span style="font-size:11.5px;color:var(--text-secondary)">读自评流水与笔记，判断"为什么记不住"</span>'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="ai-diag">' + (S.diagBusy ? '分析中…' : (r ? '重新诊断' : '诊断为什么记不住')) + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">需先配置 AI</button>')
      + '</div>')
    if (!aiReady(ctx)) {
      out.push('<div class="' + NS + 'note info"><div><b>这个区块需要 AI</b>'
        + '训练台、会话历史、遗忘笔记、强化包、队列、导出全部本地可用，不配 AI 也能用。</div></div>')
    }
    if (S.diagErr) out.push('<div class="' + NS + 'note warn"><div><b>没能诊断</b>' + esc(S.diagErr) + '</div></div>')
    if (r) {
      if (stale) out.push('<div class="' + NS + 'note info"><div><b>基于旧流水</b>又有新的自评或笔记了，建议重新诊断。</div></div>')
      out.push('<div class="' + NS + 'note warn"><div><b>' + esc(r.pattern || '—') + '</b>' + esc(r.evidence || '') + '</div></div>')
      if (r.rootcause) out.push('<div class="' + NS + 'note info"><div><b>最可能的根因</b>' + esc(r.rootcause) + '</div></div>')
      if (Array.isArray(r.fix) && r.fix.length) {
        out.push('<h4 style="margin:10px 0 6px;font-size:12.5px">怎么改</h4>'
          + r.fix.map(function (x, i) {
            return '<div class="' + NS + 'row"><span>' + (i + 1) + '. ' + esc(x) + '</span></div>'
          }).join(''))
      }
      out.push('<p class="' + NS + 'empty" style="font-size:11px;text-align:left;padding:8px 0 0">生成于 '
        + esc(timeText(r.at)) + ' · 只发日期 + 题目标识 + 结果 + 你写的笔记，不发题干与答案</p>')
    } else if (aiReady(ctx) && !S.diagBusy) {
      out.push('<div class="' + NS + 'empty">还没有诊断。AI 会读最近的自评流水和你写的遗忘笔记，'
        + '判断反复记不住的那几道到底是什么问题。</div>')
    }
    return out.join('')
  }

  function askDiag(ctx, root, S) {
    if (!aiReady(ctx)) { S.diagErr = '还没配置 AI：去「设置 → AI 接口」填好后重试。'; render(root, ctx, S); return }
    if (S.diagBusy) return
    if (S.hist.length + S.notes.length < 3) {
      S.diagErr = '样本太少（自评 ' + S.hist.length + ' 条 + 笔记 ' + S.notes.length + ' 条），现在诊断只能是编。先练几场。'
      render(root, ctx, S); return
    }
    S.diagBusy = true; S.diagErr = ''
    render(root, ctx, S)
    var rows = []
    S.hist.slice(-40).reverse().forEach(function (e) {
      rows.push((e.day || '') + '|' + String(e.id || '') + '|' + (e.remembered ? '记住了' : '没记住'))
    })
    var noteRows = S.notes.slice(0, 12).map(function (n) {
      return '笔记|' + trunc(n.stem || '', 30) + '|为什么:' + trunc(n.why, 40) + '|怎么记:' + trunc(n.how, 40)
    })
    var sys = '你是记忆诊断师。用户给你一份错题自评流水（日期|题目标识|结果）和自写笔记。'
      + '你要判断**遗忘的形态**，而不是复述。只输出 JSON，不要 markdown：'
      + '{"pattern":"遗忘形态判断（≤30字）","evidence":"引用具体条目支撑（1-2句，必须含次数或日期）",'
      + '"rootcause":"最可能的根因（概念/方法/审题/计算，挑最像的）","fix":["怎么改，2-3条，要可执行"]}'
      + '严格纪律：样本少就明说"样本不足"；不许编造流水里没有的题目；fix 不许写"多复习""加强记忆"这类废话。'
    var usr = '自评流水（共 ' + rows.length + ' 条，最近在前）：\n' + rows.join('\n')
      + (noteRows.length ? '\n\n用户笔记：\n' + noteRows.join('\n') : '')
      + '\n\n请判断遗忘形态并给对策。'
    try {
      ctx.ai.json(sys, usr, { ctx: 'plugin.ai' }).then(function (r) {
        S.diagBusy = false
        var o = (r && typeof r === 'object') ? r : {}
        if (!o.pattern && !o.evidence) {
          S.diagErr = 'AI 这次没给出可用结果（结构不完整）。可以再点一次。'
          render(root, ctx, S); return
        }
        var rec = {
          at: Date.now(), key: diagKey(S.hist, S.notes),
          pattern: String(o.pattern || ''), evidence: String(o.evidence || ''),
          rootcause: String(o.rootcause || ''),
          fix: Array.isArray(o.fix) ? o.fix.map(String).slice(0, 4) : []
        }
        diagSave(ctx, rec)
        S.diag = rec
        render(root, ctx, S)
      }).catch(function (e) {
        S.diagBusy = false
        S.diagErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 80)
        render(root, ctx, S)
      })
    } catch (e) {
      S.diagBusy = false
      S.diagErr = 'AI 调用异常：' + String((e && e.message) || e).slice(0, 80)
      render(root, ctx, S)
    }
  }

  /* ══════════════ 19. 视图表与导出文档 ══════════════ */

  var VIEWS = [
    { k: 'train', t: '训练台', f: viewTrain },
    { k: 'history', t: '会话历史', f: viewHistory },
    { k: 'notes', t: '遗忘笔记', f: viewNotes },
    { k: 'plans', t: '强化包', f: viewPlans },
    { k: 'queue', t: '待唤醒队列', f: viewQueue },
    { k: 'data', t: '数据与诊断', f: viewData },
    { k: 'config', t: '设置', f: viewConfig }
  ]

  function snapshotJSON(S) {
    return JSON.stringify({
      plugin: PID, version: VERSION, exportedAt: new Date().toISOString(), schema: SCHEMA,
      current: {
        total: S.all.length, due: S.dueList.length,
        questions: S.dueList.map(function (m) {
          return {
            id: String(m.id == null ? '' : m.id), stem: flat(m.stem || m.desc || ''),
            subject: subjectOfMistake(m), reviewedAt: m.reviewedAt || null, needRetell: !!m.needRetell
          }
        })
      },
      sessions: S.sessions, notes: S.notes, plans: S.plans, daily: S.daily, config: S.cfg
    }, null, 2)
  }

  function reportMD(ctx, S) {
    var lines = []
    var items = 0, ok = 0
    S.sessions.forEach(function (s) { items += s.stats.total; ok += s.stats.ok })
    lines.push('# 回忆训练 · 训练报告')
    lines.push('')
    lines.push('> 生成时间：' + new Date().toLocaleString())
    lines.push('> 会话：' + S.sessions.length + ' 场 / ' + items + ' 题次（记住 ' + ok + ' 次）')
    lines.push('> 遗忘笔记：' + S.notes.length + ' 条 · 强化包：' + S.plans.length + ' 个')
    lines.push('')
    lines.push('## 当前状态')
    lines.push('')
    lines.push('- 错题总数：' + S.all.length)
    lines.push('- 待唤醒：' + S.dueList.length + ' 道')
    lines.push('- 近 7 天自评：' + S.st7.all + ' 次，记住 ' + S.st7.ok + ' 次（记住率 '
      + (S.st7.all ? S.st7.rate + '%' : '无数据') + '）')
    lines.push('')
    lines.push('## 有依据的判断')
    lines.push('')
    S.insights.forEach(function (x) { lines.push('- **' + x.title + '**：' + x.body) })
    lines.push('')
    lines.push('## 会话')
    lines.push('')
    lines.push('| 开始 | 来源 | 题数 | 记住 | 没记住 | 用时 | 说明 |')
    lines.push('|---|---|---|---|---|---|---|')
    S.sessions.forEach(function (s) {
      lines.push('| ' + timeText(s.startedAt) + ' | ' + MODE_LABEL[s.mode] + ' | ' + s.stats.total
        + ' | ' + s.stats.ok + ' | ' + s.stats.fail + ' | ' + durText(s.endedAt - s.startedAt)
        + ' | ' + (s.partial ? '中途结束' : '完整') + ' |')
    })
    lines.push('')
    lines.push('## 单题明细')
    lines.push('')
    S.sessions.forEach(function (s) {
      lines.push('### ' + timeText(s.startedAt) + ' · ' + MODE_LABEL[s.mode])
      lines.push('')
      s.items.forEach(function (it, i) {
        var n = it.noteId ? findNote(S.notes, it.noteId) : null
        lines.push('- ' + (i + 1) + '. ' + flat(it.stem).replace(/\|/g, '\\|') + ' —— '
          + (it.ok ? '记住' : '没记住') + '（' + durText(it.ms) + '）'
          + (n ? ' · 笔记：' + flat(noteSelfText(n)) : (it.selfNote ? ' · 笔记：' + flat(it.selfNote) : '')))
      })
      lines.push('')
    })
    lines.push('## 遗忘笔记')
    lines.push('')
    if (!S.notes.length) lines.push('- 没有笔记。')
    else S.notes.forEach(function (n) {
      lines.push('- **' + flat(n.stem || '（无题干）') + '** · ' + dkey(n.createdAt))
      if (n.why) lines.push('  - 为什么忘：' + flat(n.why))
      if (n.how) lines.push('  - 下次怎么记：' + flat(n.how))
    })
    lines.push('')
    lines.push('## 强化包')
    lines.push('')
    if (!S.plans.length) lines.push('- 没有强化包。')
    else S.plans.forEach(function (p) {
      lines.push('- ' + p.title + '：' + p.done + '/' + p.rounds + ' 轮 · ' + PLAN_STATUS[p.status]
        + ' · ' + p.mistakeIds.length + ' 题 · 建于 ' + p.startDay)
    })
    return lines.join('\n')
  }

  /* ══════════════ 20. 事件：动作分发 ══════════════ */

  function idOf(el, value) {
    var id = el && el.getAttribute && el.getAttribute('data-id')
    return id || value || ''
  }

  function doAct(ctx, S, root, act, value, el) {
    if (act === 'tab') {
      setView(ctx, S, value)
      S.hsel = ''
      /* 切视图时重读一次本机数据：别的视图里刚删/刚撤销的东西不该还挂在内存里 */
      refresh(S, ctx)
      render(root, ctx, S)
      return
    }
    if (act === 'filter') { setFilter(ctx, value); S.viewFilter = value; refresh(S, ctx); render(root, ctx, S); return }
    if (act === 'subject') { setSubject(ctx, value); S.subject = value; render(root, ctx, S); return }
    if (act === 'sort') { S.sort = value === 'weak' ? 'weak' : 'oldest'; render(root, ctx, S); return }
    if (act === 'minutes') { S.minutes = num(value, 10); render(root, ctx, S); return }

    /* ── 训练台：开始 / 进行 / 结束 ── */
    if (act === 'run-start') {
      var kind = value === 'subject' ? 'subject' : (value === 'time' ? 'time' : 'due')
      var run = buildRun(ctx, kind, {
        subject: S.subject, minutes: num(S.minutes, 10), count: S.cfg.sessionSize
      })
      if (!run) {
        toast(ctx, kind === 'subject'
          ? '「' + S.subject + '」下没有待唤醒的题。换一个科目，或切到队列看全部。'
          : '待唤醒队列是空的，没有可练的题。', 'warn')
        return
      }
      S.run = run
      S.lastSessionId = ''
      render(root, ctx, S)
      return
    }
    if (act === 'run-resume') { S.run = runGet(ctx); render(root, ctx, S); return }
    if (act === 'run-discard') {
      if (!S.run) return
      if (!confirmDo(ctx, '放弃这一场？已自评的题会写回错题本，但这一场不会留在会话历史里。')) return
      runClear(ctx)
      S.run = null
      toast(ctx, '已放弃这一场', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'run-flip') {
      if (!S.run) return
      S.run.flipped = !S.run.flipped
      runSave(ctx, S.run)
      render(root, ctx, S)
      return
    }
    if (act === 'run-ok' || act === 'run-no') {
      if (!S.run) return
      var okFlag = act === 'run-ok'
      if (!gradeRunItem(ctx, S, okFlag)) return
      S.run.flipped = true
      render(root, ctx, S)
      return
    }
    if (act === 'run-note-save') { saveItemNote(ctx, S, false); render(root, ctx, S); return }
    if (act === 'run-next') {
      if (!S.run) return
      var cur = S.run.items[S.run.idx]
      if (!cur || cur.ok === null) { toast(ctx, '先自评这一题（记住了 / 没记住）再继续', 'warn'); return }
      if (cur.why || cur.how || (cur.tags && cur.tags.length)) {
        if (!cur.noteId) saveItemNote(ctx, S, true)
      }
      if (S.run.idx >= S.run.items.length - 1) {
        var s2 = finishRun(ctx, S, false)
        refresh(S, ctx)
        if (s2) toast(ctx, '这一场完成：' + s2.stats.ok + ' / ' + s2.stats.total + ' 记住', 'success')
        render(root, ctx, S)
        return
      }
      S.run.idx++
      S.run.flipped = false
      S.run.shownAt = Date.now()
      runSave(ctx, S.run)
      render(root, ctx, S)
      return
    }
    if (act === 'run-end') {
      if (!S.run) return
      var doneN = S.run.items.filter(function (it) { return it.ok !== null }).length
      var rest = S.run.items.length - doneN
      if (!doneN) {
        if (!confirmDo(ctx, '这一场还没自评任何题，结束就等于放弃。确定吗？')) return
        runClear(ctx); S.run = null; render(root, ctx, S); return
      }
      if (rest > 0 && !confirmDo(ctx, '还有 ' + rest + ' 题没自评，结束后这一场记为"中途结束"（已自评的题保留）。继续？')) return
      var cur2 = S.run.items[S.run.idx]
      if (cur2 && (cur2.why || cur2.how)) { if (!cur2.noteId) saveItemNote(ctx, S, true) }
      var s3 = finishRun(ctx, S, rest > 0)
      refresh(S, ctx)
      if (s3) toast(ctx, '这一场已保存：' + s3.stats.ok + ' / ' + s3.stats.total + ' 记住', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'run-again') {
      var last = findSession(S.sessions, S.lastSessionId)
      if (!last) return
      /* 用同样题重建：按上一场的题号重新组一场，题目以 Store 当前内容为准 */
      var picks = []
      last.items.forEach(function (it) {
        var m = findMistakeById(S, it.mistakeId)
        if (m) picks.push(m)
      })
      if (!picks.length) { toast(ctx, '这些题在错题本里已经找不到了，没法重练', 'warn'); return }
      var run2 = {
        id: uid('r'), mode: last.mode, startedAt: Date.now(),
        items: picks.map(function (m) { return mkItem(m, null, {}) }),
        idx: 0, flipped: false, planId: last.planId, shownAt: Date.now()
      }
      runSave(ctx, run2)
      S.run = run2
      S.lastSessionId = ''
      render(root, ctx, S)
      return
    }
    if (act === 'run-dismiss') { S.lastSessionId = ''; render(root, ctx, S); return }

    /* ── 会话历史 ── */
    if (act === 'h-detail') {
      var hid = idOf(el, value)
      S.hsel = S.hsel === hid ? '' : hid
      render(root, ctx, S)
      return
    }
    if (act === 'hpage') { S.hpage = Math.max(0, S.hpage + num(value, 0)); rerenderList(ctx, S, root); return }
    if (act === 'h-del') {
      var delId = idOf(el, value)
      var del = findSession(S.sessions, delId)
      if (!del) return
      if (!confirmDo(ctx, '删除这场会话？' + '\n\n' + timeText(del.startedAt) + ' · ' + del.stats.total + ' 题'
        + '\n\n删完可以在页面顶部撤销（只保留最近一次）。不改错题本的 reviewedAt。')) return
      undoSet(ctx, 'session', '删除会话', { sessions: [del] })
      sessionsSave(ctx, S.sessions.filter(function (x) { return x.id !== delId }))
      if (S.hsel === delId) S.hsel = ''
      refresh(S, ctx)
      toast(ctx, '已删除，可撤销', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 笔记 ── */
    if (act === 'n-new') { S.nedit = { id: '', stem: '', why: '', how: '', tags: [] }; render(root, ctx, S); return }
    if (act === 'n-edit') {
      var nn = findNote(S.notes, idOf(el, value))
      if (!nn) return
      S.nedit = { id: nn.id, stem: nn.stem, why: nn.why, how: nn.how, tags: nn.tags.slice() }
      render(root, ctx, S)
      return
    }
    if (act === 'n-cancel') { S.nedit = null; render(root, ctx, S); return }
    if (act === 'n-save') {
      var d = S.nedit || {}
      var n = normNote({
        id: d.id || '', mistakeId: d.mistakeId || '', stem: d.stem, why: d.why, how: d.how,
        tags: d.tags || [], createdAt: Date.now(), updatedAt: Date.now(), sessionId: d.sessionId || ''
      })
      if (!n) { toast(ctx, '笔记至少要有"为什么忘"或"下次怎么记"之一', 'warn'); return }
      var old = d.id ? findNote(S.notes, d.id) : null
      if (old) { n.createdAt = old.createdAt; n.mistakeId = n.mistakeId || old.mistakeId; n.sessionId = n.sessionId || old.sessionId }
      notesSave(ctx, upsertNote(S.notes, n))
      S.nedit = null
      refresh(S, ctx)
      toast(ctx, old ? '笔记已保存' : '笔记已新建', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'n-del') {
      var nd = findNote(S.notes, idOf(el, value))
      if (!nd) return
      if (!confirmDo(ctx, '删除这条笔记？' + '\n\n' + trunc(nd.stem, 60) + '\n\n删完可以撤销。历史会话里的快照不会跟着消失。')) return
      undoSet(ctx, 'note', '删除笔记', { notes: [nd] })
      notesSave(ctx, S.notes.filter(function (x) { return x.id !== nd.id }))
      if (S.nedit && S.nedit.id === nd.id) S.nedit = null
      refresh(S, ctx)
      toast(ctx, '已删除，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'ntag') { S.ntag = value || '全部'; rerenderList(ctx, S, root); return }

    /* ── 强化包 ── */
    if (act === 'p-rounds') { S.planRounds = num(value, 3) === 5 ? 5 : 3; render(root, ctx, S); return }
    if (act === 'p-create') {
      var pool = planPool(S)
      if (!pool.length) { toast(ctx, '没有可打包的题：先练一场，或等某题反复没记住', 'warn'); return }
      var ids = pool.map(function (r) { return r.id })
      var plan = normPlan({
        id: '', title: planTitleOf(pool),
        mistakeIds: ids, rounds: num(S.planRounds, 3) === 5 ? 5 : 3, done: 0,
        startDay: dkey(), status: 'active'
      })
      if (!plan) return
      plansSave(ctx, [plan].concat(S.plans))
      refresh(S, ctx)
      toast(ctx, '已建包：' + plan.mistakeIds.length + ' 题 · ' + plan.rounds + ' 轮', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'p-train') {
      var p = findPlan(S.plans, idOf(el, value))
      if (!p) return
      if (p.status === 'archived') { toast(ctx, '这个包已归档，先取消归档再练', 'warn'); return }
      var pr = buildRun(ctx, 'plan', { planId: p.id })
      if (!pr) { toast(ctx, '这个包里的题在错题本里都找不到了，建议删除这个包', 'warn'); return }
      S.run = pr
      S.lastSessionId = ''
      setView(ctx, S, 'train')
      render(root, ctx, S)
      return
    }
    if (act === 'p-check') {
      var p2 = planAddRound(ctx, idOf(el, value))
      if (!p2) return
      refresh(S, ctx)
      toast(ctx, p2.status === 'done' ? '已达到轮数，这个包自动归档为已完成' : '已打勾：' + p2.done + ' / ' + p2.rounds + ' 轮', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'p-archive') {
      var p3 = findPlan(S.plans, idOf(el, value))
      if (!p3) return
      p3.status = 'archived'; p3.updatedAt = Date.now()
      plansSave(ctx, S.plans.map(function (x) { return x.id === p3.id ? p3 : x }))
      refresh(S, ctx)
      render(root, ctx, S)
      return
    }
    if (act === 'p-del') {
      var p4 = findPlan(S.plans, idOf(el, value))
      if (!p4) return
      if (!confirmDo(ctx, '删除强化包「' + p4.title + '」？题目本身不会被删，只是这个包没了。删完可撤销。')) return
      undoSet(ctx, 'plan', '删除强化包', { plans: [p4] })
      plansSave(ctx, S.plans.filter(function (x) { return x.id !== p4.id }))
      refresh(S, ctx)
      toast(ctx, '已删除，可撤销', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 队列：一次性自评 ── */
    if (act === 'q-open') { S.qOpen[idOf(el, value)] = !S.qOpen[idOf(el, value)]; render(root, ctx, S); return }
    if (act === 'q-ok' || act === 'q-no') {
      var qm = findMistakeById(S, idOf(el, value))
      if (!qm) return
      mark(ctx, qm, act === 'q-ok')
      refresh(S, ctx)
      render(root, ctx, S)
      return
    }

    /* ── 数据 / 撤销 / 设置 ── */
    if (act === 'export-json') {
      try {
        ctx.api.download('回忆训练_快照_' + dkey() + '.json', snapshotJSON(S), 'application/json')
        toast(ctx, '已导出 ' + S.sessions.length + ' 场会话', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'export-md') {
      try {
        ctx.api.download('回忆训练_报告_' + dkey() + '.md', reportMD(ctx, S), 'text/markdown;charset=utf-8')
        toast(ctx, '报告已导出', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'ai-diag') { askDiag(ctx, root, S); return }
    if (act === 'undo') {
      var u = undoGet(ctx)
      if (!u) { toast(ctx, '没有可撤销的操作', 'warn'); return }
      if (u.sessions.length) {
        var sm = S.sessions.slice()
        u.sessions.forEach(function (s) { if (!findSession(sm, s.id)) sm.push(s) })
        sessionsSave(ctx, sm)
      }
      if (u.notes.length) {
        var nm = S.notes.slice()
        u.notes.forEach(function (n) { nm = upsertNote(nm, n) })
        notesSave(ctx, nm)
      }
      if (u.plans.length) {
        var pm = S.plans.slice()
        u.plans.forEach(function (p) { if (!findPlan(pm, p.id)) pm.push(p) })
        plansSave(ctx, pm)
      }
      undoClear(ctx)
      refresh(S, ctx)
      toast(ctx, '已撤销：' + (u.label || '删除'), 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'clear-sessions') {
      if (!S.sessions.length) { toast(ctx, '没有训练会话可清空', 'warn'); return }
      if (!confirmDo(ctx, '清空全部 ' + S.sessions.length + ' 场训练会话？笔记与强化包不受影响。清空后可撤销一次。')) return
      undoSet(ctx, 'sessions', '清空训练历史', { sessions: S.sessions })
      sessionsSave(ctx, [])
      refresh(S, ctx)
      toast(ctx, '训练历史已清空（可撤销）', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'clear-notes') {
      if (!S.notes.length) { toast(ctx, '没有笔记可清空', 'warn'); return }
      if (!confirmDo(ctx, '清空全部 ' + S.notes.length + ' 条遗忘笔记？清空后可撤销一次。')) return
      undoSet(ctx, 'notes', '清空遗忘笔记', { notes: S.notes })
      notesSave(ctx, [])
      S.nedit = null
      refresh(S, ctx)
      toast(ctx, '笔记已清空（可撤销）', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'clear-plans') {
      if (!S.plans.length) { toast(ctx, '没有强化包可清空', 'warn'); return }
      if (!confirmDo(ctx, '清空全部 ' + S.plans.length + ' 个强化包？题目本身不会被删。清空后可撤销一次。')) return
      undoSet(ctx, 'plans', '清空强化包', { plans: S.plans })
      plansSave(ctx, [])
      refresh(S, ctx)
      toast(ctx, '强化包已清空（可撤销）', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'cfg-panel' || act === 'cfg-auto' || act === 'cfg-note') {
      var key = act === 'cfg-panel' ? 'showPanel' : (act === 'cfg-auto' ? 'autoRecord' : 'notePrompt')
      var patch = {}
      patch[key] = !S.cfg[key]
      S.cfg = cfgSet(ctx, patch)
      render(root, ctx, S)
      return
    }
  }

  /* ══════════════ 21. 事件：输入（不整页重绘） ══════════════ */

  function onInput(ctx, S, root, el) {
    if (!el || !el.getAttribute) return
    var act = el.getAttribute('data-act')
    if (!act) return

    if (act === 'hq') { S.hq = el.value; S.hpage = 0; rerenderList(ctx, S, root); return }
    if (act === 'nq') { S.nq = el.value; rerenderList(ctx, S, root); return }
    if (act === 'pq') { S.pq = el.value; rerenderList(ctx, S, root); return }

    if (act === 'run-why' || act === 'run-how' || act === 'run-tags') {
      if (!S.run) return
      var it = S.run.items[S.run.idx]
      if (!it) return
      if (act === 'run-why') it.why = el.value
      else if (act === 'run-how') it.how = el.value
      else it.tags = String(el.value).split(/[\s,，]+/).filter(Boolean).slice(0, MAX_TAGS)
      runSave(ctx, S.run)
      return
    }

    if (act === 'n-stem' || act === 'n-why' || act === 'n-how' || act === 'n-tags') {
      var d = S.nedit || {}
      if (act === 'n-stem') d.stem = el.value
      else if (act === 'n-why') d.why = el.value
      else if (act === 'n-how') d.how = el.value
      else d.tags = String(el.value).split(/[\s,，]+/).filter(Boolean).slice(0, MAX_TAGS)
      S.nedit = d
      return
    }
  }

  function rerenderList(ctx, S, root) {
    var box = root.querySelector('[data-region="list"]')
    if (!box) { rerenderBody(ctx, S, root); return }
    try {
      if (S.view === 'history') box.innerHTML = historyList(ctx, S)
      else if (S.view === 'notes') box.innerHTML = notesList(ctx, S)
      else if (S.view === 'plans') box.innerHTML = plansList(ctx, S)
      else rerenderBody(ctx, S, root)
    } catch (e) { rerenderBody(ctx, S, root) }
  }

  function rerenderBody(ctx, S, root) {
    var page = root.querySelector('[data-region="body"]')
    if (!page) { render(root, ctx, S); return }
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0]
    if (!cur) return
    try { page.innerHTML = cur.f(ctx, S) } catch (e) { render(root, ctx, S) }
  }

  /**
   * 【踩过的坑】委托必须挂在包含 tab 与撤销条的 root 上，不能只挂 body：
   * 只挂 body 时点 tab 完全没反应（页面像死的，控制台干净）。
   * root.innerHTML 整体重绘会丢监听，所以用 __dmBound 幂等标记只绑一次。
   */
  function bindRegion(root, ctx, S) {
    if (!root || root.__dmBound) return
    root.__dmBound = true
    root.addEventListener('click', function (ev) {
      var t = ev.target
      for (var i = 0; i < 6 && t && t !== root; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        try { doAct(ctx, S, root, a, t.getAttribute('data-v'), t) }
        catch (e) { toast(ctx, '操作失败：' + ((e && e.message) || e), 'danger') }
        return
      }
    })
    root.addEventListener('input', function (ev) { onInput(ctx, S, root, ev.target) })
    root.addEventListener('change', function (ev) {
      var el = ev.target
      if (!el || !el.getAttribute) return
      var a = el.getAttribute('data-act')
      if (a === 'hmode') { S.hmode = el.value; S.hpage = 0; rerenderList(ctx, S, root) }
      else if (a === 'hsort') { S.hsort = el.value; S.hpage = 0; rerenderList(ctx, S, root) }
      else if (a === 'nsort') { S.nsort = el.value; rerenderList(ctx, S, root) }
      else if (a === 'pstatus') { S.pstatus = el.value; rerenderList(ctx, S, root) }
      else if (a === 'cfg-focus') {
        S.cfg = cfgSet(ctx, { focusOnOpen: el.value })
        S.viewFilter = FILTER_FROM_CONFIG[el.value] || 'due'
        setFilter(ctx, S.viewFilter)
        refresh(S, ctx)
        render(root, ctx, S)
      } else if (a === 'cfg-interval') {
        S.cfg = cfgSet(ctx, { baseInterval: num(el.value, 3) })
        refresh(S, ctx)
        render(root, ctx, S)
      } else if (a === 'cfg-weak') {
        S.cfg = cfgSet(ctx, { weakTimes: clamp(el.value, 2, 5, 2) })
        refresh(S, ctx)
        render(root, ctx, S)
      } else if (a === 'cfg-size') {
        S.cfg = cfgSet(ctx, { sessionSize: clamp(el.value, 5, 20, 10) })
        render(root, ctx, S)
      } else {
        onInput(ctx, S, root, el)
      }
    })
  }

  /* ══════════════ 22. Shell ══════════════ */

  function render(root, ctx, S) {
    if (!root) return
    S.root = root
    var u = undoGet(ctx)
    var header = '<div class="' + NS + 'tabs" role="tablist">'
      + VIEWS.map(function (v) {
        return '<button class="' + NS + 'tab' + (S.view === v.k ? ' on' : '') + '" data-act="tab" data-v="' + v.k
          + '" role="tab" aria-selected="' + (S.view === v.k ? 'true' : 'false') + '">' + esc(v.t) + '</button>'
      }).join('') + '</div>'
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0] || VIEWS[0]
    var body = ''
    try { body = cur.f(ctx, S) } catch (e) {
      body = '<div class="' + NS + 'note warn"><div><b>这个视图渲染失败了</b>'
        + esc((e && e.message) || e) + ' —— 切到「训练台」还能继续用。</div></div>'
    }
    var undoBar = u
      ? '<div class="' + NS + 'note info" style="margin:0"><div><b>刚' + esc(u.label)
        + '：' + (u.sessions.length ? u.sessions.length + ' 场会话' : '')
        + (u.notes.length ? u.notes.length + ' 条笔记' : '')
        + (u.plans.length ? u.plans.length + ' 个强化包' : '')
        + '</b><span style="margin-left:8px"><button class="' + NS + 'btn sm pri" data-act="undo">撤销</button></span></div></div>'
      : ''
    root.innerHTML = '<div class="' + NS + 'page">' + header + undoBar
      + '<div data-region="body">' + body + '</div></div>'
    bindRegion(root, ctx, S)
  }

  function kpi(label, value, extra) {
    return '<div class="' + NS + 'kpi"><b>' + esc(value) + '</b><span>' + esc(label)
      + (extra ? '<i>' + esc(extra) + '</i>' : '') + '</span></div>'
  }
  function noteBox(x) {
    return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>'
      + esc(x.body) + '</div></div>'
  }

  function mount(el, ctx) {
    style(ctx)
    migrate(ctx)
    if (cfgGet(ctx).autoRecord) { try { recordDaily(ctx, false) } catch (e) { } }
    var S = stateOf(ctx)
    S.minutes = 10
    S.planRounds = 3
    S.nsort = 'new'
    render(el, ctx, S)
    return function () {
      el.__dmBound = false
      el.innerHTML = ''
    }
  }

  /* ══════════════ 23. 面板（保留 id dm-due） ══════════════ */

  function panel(ctx) {
    style(ctx)
    if (!cfgGet(ctx).showPanel) return ''
    var all = mistakesOf(ctx), due = dueOf(all).length
    var sessions = sessionsGet(ctx)
    var today = sessions.filter(function (s) { return dkey(s.startedAt) === dkey() })
    var items = 0, ok = 0
    today.forEach(function (s) { items += s.stats.total; ok += s.stats.ok })
    var run = runGet(ctx)
    return '<div class="' + NS + 'panel">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">'
      + '<span>' + I('clock', '时') + ' 每日错题唤醒</span>'
      + '<span style="font-size:11px;color:var(--text-secondary)">今日 ' + today.length + ' 场</span></div>'
      + '<div class="' + NS + 'kpi"><span>待唤醒</span><b>' + due + ' 道</b></div>'
      + '<div style="color:var(--text-secondary);font-size:11.5px">'
      + (items ? '今天练了 ' + items + ' 题，记住率 ' + rate(ok, items) + '%'
        : (run ? '有一场训练停在第 ' + (run.idx + 1) + ' 题' : '今天还没有训练记录，21:00 会弹最久没回顾那道'))
      + '</div>'
      + '<button class="btn btn-sm btn-ghost">打开回忆训练（alt+m）</button></div>'
  }

  /* ══════════════ 24. 注册 ══════════════ */

  var api = {
    id: PID,
    name: '每日错题唤醒',
    version: VERSION,
    author: '内置',
    desc: '回忆训练：把错题练成一场场可回看的会话 —— 逐题先回想再翻答案自评，没记住就写遗忘笔记；'
      + '会话历史看单题结果与记住率变化，强化包对反复错的题逐轮练到通过。'
      + '保留每日 21:00 唤醒与 reviewedAt / needRetell 写回。',
    tools: [{
      id: 'daily-mistake-drill-page', title: '错题唤醒', icon: '' + I('clock', '时') + '',
      mount: function (el, ctx) { return mount(el, ctx) }
    }],
    init: function (ctx) {
      try {
        migrate(ctx)
        if (cfgGet(ctx).autoRecord) recordDaily(ctx, false)
      } catch (e) { }
    },
    shortcuts: [{ key: 'alt+m', label: '打开错题唤醒', run: function (ctx) {
      try { if (ctx && ctx.api && ctx.api.goTool) ctx.api.goTool('daily-mistake-drill-page') } catch (e) { }
    } }],
    panels: [{
      id: 'dm-due', title: '每日错题唤醒', icon: '' + I('clock', '时') + '', width: 320, height: 200,
      render: panel
    }],
    config: [
      { key: 'focusOnOpen', label: '打开工具页时默认筛选', type: 'select', default: '待唤醒', options: ['待唤醒', '全部', '已记住'] },
      { key: 'showPanel', label: '显示常驻面板', type: 'bool', default: true },
      { key: 'autoRecord', label: '每天自动记录待唤醒快照', type: 'bool', default: true }
    ],
    hooks: {
      focusDone: function (ctx) { try { if (cfgGet(ctx).autoRecord) recordDaily(ctx, false) } catch (e) { } },
      taskDone: function (ctx) { try { if (cfgGet(ctx).autoRecord) recordDaily(ctx, false) } catch (e) { } }
    },
    queries: [
      /* 原 dm-due：key / label / 核心口径原样保留 */
      { key: 'dm-due', label: '待唤醒错题', run: function (ctx) {
        var all = mistakesOf(ctx), due = dueOf(all).length
        return due ? '错题队列里有 ' + due + ' 题待唤醒（共 ' + all.length + ' 题），最久未回顾的那道会先来。'
          : '错题队列目前全部已回顾。'
      } },
      { key: 'dm-today', label: '今日自评进度', run: function (ctx) {
        var hist = histGet(ctx), today = histOfDay(hist, dkey())
        var ok = today.filter(function (x) { return x.remembered }).length
        var due = dueOf(mistakesOf(ctx)).length
        return '今天已自评 ' + today.length + ' 次（记住 ' + ok + ' / 没记住 ' + (today.length - ok)
          + '），当前还有 ' + due + ' 道待唤醒。每天 21:00 会弹最久未回顾的一张。'
      } },
      { key: 'dm-stats', label: '错题自评记住率', run: function (ctx) {
        var hist = histGet(ctx)
        if (hist.length < 3) return '自评记录只有 ' + hist.length + ' 条，还不足以算记住率趋势（至少 3 条）。'
        var st = statsOf(hist, 7)
        var dir = st.trend === 'up' ? '在回升' : st.trend === 'down' ? '在下降' : '基本持平'
        return '近 7 天自评 ' + st.all + ' 次，记住 ' + st.ok + ' 次（' + st.rate + '%），'
          + '与前半段相比' + dir + '（' + (st.delta >= 0 ? '+' : '') + st.delta + ' 个百分点）。'
      } },
      { key: 'dm-weak', label: '反复没记住的错题', run: function (ctx) {
        var cfg = cfgGet(ctx), hist = histGet(ctx)
        var rec = recurringStats(hist)
        if (hist.length < 3) return '自评记录只有 ' + hist.length + ' 条，还不能判断哪些题"反复"忘记（至少 3 条）。'
        if (!rec.multi) return '已自评的 ' + rec.total + ' 道题里，没有哪道忘过两次以上。'
        var weak = weakList(failureMap(hist), cfg.weakTimes)
        return '在 ' + rec.total + ' 道被自评过的题里，' + rec.multi + ' 道至少忘过两次；最该插队的是「'
          + trunc(weak[0].stem || '未命名题目', 30) + '」，忘 ' + weak[0].miss + ' 次、记住 ' + weak[0].ok
          + ' 次。' + intervalOf(weak[0], cfg, null).text + '。'
      } },
      { key: 'dm-interval', label: '错题该隔多久再唤醒', run: function (ctx) {
        var cfg = cfgGet(ctx), m = dueOf(mistakesOf(ctx))[0]
        if (!m) return '当前没有待唤醒的错题，不需要安排间隔。'
        var r = failureMap(histGet(ctx))[String(m.id == null ? '' : m.id)]
        var iv = intervalOf(r, cfg, m)
        return '最久未回顾的题是「' + trunc(m.stem || m.desc || '未命名题目', 28) + '」。'
          + (r ? '历史自评 ' + (r.ok + r.miss) + ' 次（记住 ' + r.ok + ' / 没记住 ' + r.miss + '）。' : '还没有自评记录。')
          + iv.text + '。间隔只是按自评次数给的经验区间，不是记忆算法。'
      } }
    ],
    memory: '用户装有「每日错题唤醒」（v3 回忆训练）：每天 21:00 弹最久未回顾的一题，先自己想再翻答案自评，'
      + '写回 reviewedAt / needRetell。工具页有训练台/会话历史/遗忘笔记/强化包/待唤醒队列/数据与诊断/设置。'
      + '训练会话与遗忘笔记存在插件本机，可回看每场每题的用时与结果。'
      + '用户问「今天该复习哪道错题」「待唤醒多少」（dm-due）、「今天自评了多少」（dm-today）、'
      + '「记住率怎么样」（dm-stats）、「哪些题反复错」（dm-weak）、「隔多久再复习」（dm-interval）时查对应接口；'
      + '数据不足时如实说明，不要编造趋势或结论。',

    /* 原定时器语义保持：21:00、选 ms[0]、翻卡自评三按钮、写回字段一个都不改 */
    timers: [{ at: '21:00', label: '每日错题唤醒', run: function (ctx) {
      var ms = mistakesOf(ctx)
      if (!ms.length) return
      var m = ms[0]
      var front = esc(m.stem || m.desc || '')
      if (Array.isArray(m.options) && m.options.length) front += '<br>' + m.options.map(function (o) { return esc(o) }).join('<br>')
      var html = '<div class=\'card\'><div style=\'font-weight:600;margin-bottom:6px\'>先自己回忆这道题的思路与答案：</div>'
        + '<div class=\'report\'>' + front + '</div>'
        + '<details style=\'margin-top:8px\'><summary style=\'cursor:pointer;font-size:12px\'>' + I('eye', '翻') + ' 翻开答案与解析</summary>'
        + '<div class=\'report\' style=\'margin-top:6px\'><b>答案：</b>' + esc(m.answer == null ? '—' : m.answer) + '</div>'
        + (m.solution ? '<div class=\'report\' style=\'margin-top:4px\'><b>解析：</b>' + esc(m.solution) + '</div>' : '')
        + '</details>'
        + '<div class=\'muted-sm\' style=\'margin-top:8px\'>来源：' + esc(m.desc || '错题本') + '</div></div>'
      ctx.openModal({ title: '' + I('clock', '时') + ' 今日错题唤醒', wide: true, html: html, actions: [
        { label: '' + I('cpCheck', '记') + ' 记住了', kind: 'btn-primary', onClick: function () { mark(ctx, m, true) } },
        { label: '' + I('cpCross', '忘') + ' 没记住', onClick: function () { mark(ctx, m, false) } },
        { label: '关闭' }
      ] })
    } }]
  }

  if (typeof window !== 'undefined' && window.__DM_DEBUG__) {
    window.__dmInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, stamp: stamp,
      shiftDay: shiftDay, dayDiff: dayDiff, agoText: agoText, rate: rate, durText: durText,
      cfgGet: cfgGet, cfgSet: cfgSet, mistakesOf: mistakesOf, dueOf: dueOf, shownOf: shownOf,
      subjectOfMistake: subjectOfMistake, histGet: histGet, dailyGet: dailyGet, dailySave: dailySave,
      recordDaily: recordDaily, mark: mark, writeBack: writeBack,
      normSession: normSession, sessionsGet: sessionsGet, sessionsSave: sessionsSave, mkSession: mkSession,
      normNote: normNote, notesGet: notesGet, notesSave: notesSave, upsertNote: upsertNote,
      normPlan: normPlan, plansGet: plansGet, plansSave: plansSave,
      failureMap: failureMap, weakList: weakList, recurringStats: recurringStats,
      statsOf: statsOf, intervalOf: intervalOf, insightsOf: insightsOf,
      buildRun: buildRun, gradeRunItem: gradeRunItem, finishRun: finishRun, saveItemNote: saveItemNote,
      stateOf: stateOf, refresh: refresh, reportMD: reportMD, snapshotJSON: snapshotJSON,
      migrate: migrate, mount: mount, panel: panel, VIEWS: VIEWS,
      MAX_SESSIONS: MAX_SESSIONS, VERSION: VERSION
    }
  }

  PluginBus.register(api)
})()
