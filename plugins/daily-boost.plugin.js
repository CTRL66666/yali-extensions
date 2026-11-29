/* daily-boost.plugin.js — 每日日志 · v3.0.0
 *
 * 【为什么从"面板"变成"日志"】
 * v1/v2 只能回答"今天此刻怎么样"：现读 Store、记一个心情分、存一条每日快照。
 * 它看不了前天写了什么，也没法回头补记 —— 一周过去只剩一排数字，
 * 想复盘"这周到底做成什么、卡在哪"，一个字都找不回来。
 *
 * v3 把它做成**有自己业务实体的模块**：
 *   · entries 每日日志（一天一条）：心情 / 精力双维度 + 标签 + 正文 + 明日三件事。
 *     存 ctx.data，**独立于 Store**；历史任意一天都能补记、编辑、删除。
 *   · reviews 周 / 月复盘：选周期 → 自动汇总区间统计（出勤天数 / 心情均值 /
 *     精力均值 / 任务完成）→ 写 wins / blockers / nextFocus → 存成可回看的复盘。
 *   · snaps 状态快照：v2 的 dbHistory 迁移进来，继续供趋势 / 节律 / 教练使用。
 *   · 闭环：写日报 → 时间线回看与检索 → 复盘 → 导出 JSON / Markdown；
 *     JSON 能粘回来合并（唯一可回环的格式）；删除单条 / 批量都能撤销。
 *
 * 【兼容契约 · 一个字不改】
 *   · 工具 id 'daily-boost-page'、面板 id 'daily-boost'、快捷键 alt+b；
 *   · init 里用 document.getElementById('plg-panel-daily-boost') 订阅面板刷新；
 *   · 查询 db-today（口径原样：距考研 / 今日任务 / 心情 / 连续打卡）、db-mood-trend、
 *     db-countdown、db-task-trend、db-rhythm、db-motto、db-source；
 *   · config motto（轮换 / 固定第一句 / 自定义）、moodGoal、taskGoal；
 *   · K_MOTTO 自定义那一句。
 *
 * 【口径纪律】"当前状态"仍现读 Store（倒计时 / 今日任务 / 连续打卡），插件不复制；
 * 日志是**我写下的记录**，不跟 Store 抢同一份事实。唯一的交汇点：
 * 保存**今天**的日报时，把心情分数同步写进 Store.mental —— 旧版就是这个行为，
 * 不同步就会出现"日志写 7 分、站内还是 5 分"的分叉。历史日期只记日志，
 * 不回写 Store：过去的事不该被之后补记的分数改写。
 * 心情 / 精力没记录就是 null，界面显示"未记录"，绝不拿邻近值顶上。
 */
;(function () {
  'use strict'

  var VERSION = '3.0.0'
  var PID = 'daily-boost'
  var NS = 'db-'
  var SCHEMA = 3

  var K_ENTRIES = 'dbEntries'     // 每日日志（一天一条）
  var K_REVIEWS = 'dbReviews'     // 周 / 月复盘
  var K_SNAPS = 'dbSnaps'         // 状态快照（v2 的 dbHistory 迁移到此）
  var K_SCHEMA = 'dbSchema'       // 数据结构版本（迁移用）
  var K_HISTORY = 'dbHistory'     // v2 遗产键，只读一次，不再写
  var K_MOTTO = 'dbCustomMotto'   // 自定义每日一句（契约：键名不改）
  var K_CFG = 'dbConfig'
  var K_COACH = 'dbCoach'
  var K_VIEW = 'dbView'
  var K_DRAFT = 'dbDraft'         // 未保存草稿（按天分槽，放 ctx.keep）
  var K_UNDO = 'dbUndo'           // 最近一次删除（只留一次）

  var ENTRIES_MAX = 1500
  var REVIEWS_MAX = 240
  var SNAPS_MAX = 400
  var DRAFTS_MAX = 60
  var BODY_MAX = 8000
  var TOMORROW_MAX = 3
  var TAGS_MAX = 8
  var PAGE_DEF = 15
  var DAY = 86400000

  var MOTIS = [
    '稳住，我们能赢',
    '今天多背一页，考场少慌一秒',
    '冲刺阶段，慢就是快',
    '一题一题来，分数一分一分攒',
    '别追完美的一天，追连续的一天',
    '状态不好就把任务切小，别把目标砍掉',
  ]
  var MILESTONES = [100, 80, 60, 30, 14, 7, 1]

  /* ══════════════ 1. 基础工具 ══════════════ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d) }
  function clamp(v, a, b, d) { var n = num(v, d === undefined ? a : d); return Math.max(a, Math.min(b, n)) }
  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null
    var n = Number(v)
    return isFinite(n) ? n : null
  }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function trunc(s, n) { s = flat(s); return s.length > n ? s.slice(0, n - 1) + '…' : s }
  function pad2(n) { return n < 10 ? '0' + n : String(n) }
  function nowTs() { return Date.now() }
  function NL() { return String.fromCharCode(10) }

  function dkey(t) {
    var x = t == null ? new Date() : (t instanceof Date ? t : new Date(t))
    if (isNaN(x.getTime())) x = new Date()
    return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate())
  }
  function timeText(ts) {
    var d = new Date(num(ts))
    if (isNaN(d.getTime())) return '—'
    return dkey(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }
  function isDay(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) }
  function shiftDay(key, delta) {
    var p = String(key || dkey()).split('-')
    var d = new Date(num(p[0], 1970), num(p[1], 1) - 1, num(p[2], 1))
    d.setDate(d.getDate() + delta)
    return dkey(d)
  }
  function daysBetween(a, b) {
    var pa = String(a).split('-'), pb = String(b).split('-')
    return Math.round((Date.UTC(num(pb[0]), num(pb[1]) - 1, num(pb[2])) -
      Date.UTC(num(pa[0]), num(pa[1]) - 1, num(pa[2]))) / DAY)
  }
  function weekdayName(day) {
    var p = String(day).split('-')
    var d = new Date(num(p[0]), num(p[1]) - 1, num(p[2]))
    if (isNaN(d.getTime())) return ''
    return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
  }
  function dayLabel(day) {
    if (!isDay(day)) return '—'
    return day.slice(5) + ' ' + weekdayName(day)
  }
  function weekRange(day) {
    var w = new Date(day + 'T00:00:00').getDay()
    var back = w === 0 ? 6 : w - 1
    var start = shiftDay(day, -back)
    return { start: start, end: shiftDay(start, 6) }
  }
  function monthRange(day) {
    var p = String(day).split('-')
    var y = num(p[0], 1970), m = num(p[1], 1)
    var last = new Date(y, m, 0).getDate()
    return { start: y + '-' + pad2(m) + '-01', end: y + '-' + pad2(m) + '-' + pad2(last) }
  }
  function uid(prefix) { return prefix + nowTs().toString(36) + Math.floor(Math.random() * 1296).toString(36) }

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
    try { if (ctx && typeof ctx.notify === 'function') ctx.notify({ title: String(msg), level: level || 'info', timeout: 3200 }) }
    catch (e) { }
  }
  function confirmDo(ctx, msg) {
    try { if (ctx && ctx.api && typeof ctx.api.confirm === 'function') return !!ctx.api.confirm(msg) } catch (e) { }
    try { if (typeof window !== 'undefined' && window.confirm) return !!window.confirm(msg) } catch (e) { }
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
  function todayKey(ctx) {
    try { if (ctx && typeof ctx.dkey === 'function') return ctx.dkey() } catch (e) { }
    return dkey()
  }
  function q1(root, sel) { try { return root ? root.querySelector(sel) : null } catch (e) { return null } }
  function patchHTML(root, sel, html) { var el = q1(root, sel); if (el) el.innerHTML = html }
  function patchText(root, sel, txt) { var el = q1(root, sel); if (el) el.textContent = String(txt) }

  /* ══════════════ 2. 配置 / 每日一句 ══════════════ */

  function cfgGet(ctx) {
    var d = { moodGoal: 7, taskGoal: 5, showMood: true }
    var got = dataGet(ctx, K_CFG, null)
    if (got && typeof got === 'object') {
      d.moodGoal = clamp(got.moodGoal, 0, 10, 7)
      d.taskGoal = clamp(got.taskGoal, 0, 50, 5)
      d.showMood = got.showMood !== false
    }
    return d
  }
  function cfgSet(ctx, patch) {
    var d = cfgGet(ctx)
    Object.keys(patch || {}).forEach(function (k) { if (k in d) d[k] = patch[k] })
    return dataSet(ctx, K_CFG, d)
  }
  function configRead(ctx, key, fallback) {
    try { if (ctx && typeof ctx.config === 'function') return ctx.config(key) || fallback } catch (e) { }
    return fallback
  }
  function mottoOf(ctx) {
    var v = flat(configRead(ctx, 'motto', '轮换'))
    if (v === '自定义') {
      var custom = flat(dataGet(ctx, K_MOTTO, ''))
      return custom || '（自定义还没写，去设置里填一句）'
    }
    if (v === '固定第一句') return MOTIS[0]
    return MOTIS[Math.floor(Date.now() / DAY) % MOTIS.length]
  }

  /* ══════════════ 3. 当前状态（现读 Store，不落库） ══════════════ */

  function stats(ctx) {
    var s = {}
    try { s = (ctx && ctx.Store && ctx.Store.get && ctx.Store.get()) || {} } catch (e) { }
    var left = 0
    try { left = (ctx && ctx.U && typeof ctx.U.daysTo === 'function') ? num(ctx.U.daysTo((s.settings || {}).examDate)) : 0 } catch (e) { }
    var st = {}
    try { st = (ctx && ctx.Store && typeof ctx.Store.todayTaskStats === 'function') ? ctx.Store.todayTaskStats() : {} } catch (e) { }
    var done = 0, total = 0
    Object.keys(st || {}).forEach(function (k) { done += num(st[k] && st[k][0]); total += num(st[k] && st[k][1]) })
    var mental = Array.isArray(s.mental) ? s.mental : []
    var today = todayKey(ctx)
    var mood = mental.filter(function (m) { return m && m.date === today })[0] || null
    var tasks = Array.isArray(s.tasks) ? s.tasks : []
    var streak = 0
    try { streak = (ctx && ctx.Store && typeof ctx.Store.studyStreak === 'function') ? num(ctx.Store.studyStreak()) : 0 } catch (e) { }
    return {
      s: s, left: Math.max(0, left), done: done, total: total,
      pct: total ? Math.round(done / total * 100) : 0,
      mood: mood, mental: mental, tasks: tasks, streak: streak,
      open: tasks.filter(function (t) { return t && !t.done }).slice(0, 40),
      motto: mottoOf(ctx), at: Date.now(),
    }
  }

  function moodText(m) {
    if (!m || m.mood == null) return '今天还没记录心情'
    return num(m.mood) + '/10 ' + (flat(m.note) || '（没写备注）')
  }
  function moodLevel(v) { return v == null ? '—' : (num(v) >= 8 ? '很好' : num(v) >= 6 ? '还行' : num(v) >= 4 ? '一般' : '偏低') }

  /**
   * 保存**今天**的心情进 Store.mental —— 与站内设置页同源。
   * 只改分数、保留原备注；历史日期一律不写（过去不该被今天的补记改写）。
   */
  function syncStoreMood(ctx, day, mood) {
    if (!isDay(day) || day !== todayKey(ctx) || mood == null) return false
    try {
      if (!(ctx && ctx.Store && typeof ctx.Store.update === 'function')) return false
      ctx.Store.update(function (st) {
        var arr = Array.isArray(st.mental) ? st.mental : (st.mental = [])
        var found = null
        for (var i = 0; i < arr.length; i++) if (arr[i] && arr[i].date === day) { found = arr[i]; break }
        if (found) found.mood = num(mood)
        else arr.push({ date: day, mood: num(mood), note: '' })
      })
      return true
    } catch (e) { return false }
  }

  /* ══════════════ 4. 实体层：每日日志 entries ══════════════ */

  /**
   * 一天一条。id 直接由日期派生（e-2026-11-28）—— 同一天不可能有两条，
   * 导入合并时也不会因为 id 不同而长出副本。
   * mood / energy 为 null 表示"没记录"，不是 0 分：0 分和没记是两件事。
   */
  function normEntry(x) {
    if (!x || typeof x !== 'object') return null
    var day = String(x.day || '').trim()
    if (!isDay(day)) return null
    var mood = numOrNull(x.mood)
    var energy = numOrNull(x.energy)
    var tags = Array.isArray(x.tags) ? x.tags.map(function (t) { return flat(t).slice(0, 16) })
      .filter(Boolean).slice(0, TAGS_MAX) : []
    var tomorrow = Array.isArray(x.tomorrow) ? x.tomorrow.map(function (t) { return flat(t).slice(0, 120) })
      .filter(Boolean).slice(0, TOMORROW_MAX) : []
    return {
      id: String(x.id || ('e-' + day)),
      day: day,
      mood: mood == null ? null : clamp(mood, 0, 10, 5),
      energy: energy == null ? null : clamp(energy, 0, 10, 5),
      tags: tags,
      body: String(x.body == null ? '' : x.body).slice(0, BODY_MAX),
      tomorrow: tomorrow,
      createdAt: num(x.createdAt, nowTs()),
      updatedAt: num(x.updatedAt, nowTs())
    }
  }

  function byDayAsc(a, b) { return String(a.day).localeCompare(String(b.day)) }

  function entriesGet(ctx) {
    var arr = dataGet(ctx, K_ENTRIES, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < ENTRIES_MAX; i++) {
      var e = normEntry(arr[i])
      if (e) out.push(e)
    }
    out.sort(byDayAsc)
    return out
  }
  function entriesSave(ctx, list) {
    var out = (list || []).slice(-ENTRIES_MAX)
    out.sort(byDayAsc)
    dataSet(ctx, K_ENTRIES, out)
    return out
  }
  function entryOfDay(list, day) {
    for (var i = 0; i < (list || []).length; i++) if (list[i].day === day) return list[i]
    return null
  }
  function upsertEntry(list, e) {
    var out = [], hit = false
    for (var i = 0; i < list.length; i++) {
      if (list[i].day === e.day) { out.push(e); hit = true }
      else out.push(list[i])
    }
    if (!hit) out.push(e)
    out.sort(byDayAsc)
    return out
  }
  /** 唯一写入口：规范化 → 覆盖同日 → 落库，返回落库后的条目 */
  function putEntry(ctx, raw) {
    var e = normEntry(raw)
    if (!e) return null
    entriesSave(ctx, upsertEntry(entriesGet(ctx), e))
    return e
  }
  function delEntries(ctx, days) {
    var set = {}
    ;(days || []).forEach(function (d) { set[d] = 1 })
    var gone = [], keep = []
    entriesGet(ctx).forEach(function (e) {
      if (set[e.day]) gone.push(e)
      else keep.push(e)
    })
    entriesSave(ctx, keep)
    return gone
  }
  function entriesIn(ctx, a, b) {
    return entriesGet(ctx).filter(function (e) { return e.day >= a && e.day <= b })
  }
  function searchEntries(list, q) {
    var needle = flat(q).toLowerCase()
    if (!needle) return (list || []).slice()
    return (list || []).filter(function (e) {
      var hay = [e.body, e.tags.join(' '), e.tomorrow.join(' '), e.day].join(' ').toLowerCase()
      return hay.indexOf(needle) >= 0
    })
  }
  function draftFromEntry(e, day) {
    return {
      day: day,
      mood: e ? e.mood : null,
      energy: e ? e.energy : null,
      tags: e ? e.tags.slice() : [],
      body: e ? e.body : '',
      tomorrow: e ? e.tomorrow.slice() : []
    }
  }
  function tomorrowAt(d, i) { return (d && d.tomorrow && d.tomorrow[i]) || '' }

  /* ── 草稿：按天分槽，切视图 / 切日期都不丢（放 ctx.keep，本机状态） ── */

  function draftsAll(ctx) {
    var got = keepGet(ctx, K_DRAFT, null)
    if (!got || typeof got !== 'object' || !got.days || typeof got.days !== 'object') return { day: '', days: {} }
    return got
  }
  function draftGet(ctx, day) {
    var d = draftsAll(ctx).days[day]
    if (!d || typeof d !== 'object') return null
    return {
      day: day,
      mood: numOrNull(d.mood),
      energy: numOrNull(d.energy),
      tags: Array.isArray(d.tags) ? d.tags.slice(0, TAGS_MAX) : [],
      body: String(d.body == null ? '' : d.body).slice(0, BODY_MAX),
      tomorrow: Array.isArray(d.tomorrow) ? d.tomorrow.slice(0, TOMORROW_MAX) : []
    }
  }
  function draftPut(ctx, draft) {
    if (!draft || !isDay(draft.day)) return
    var all = draftsAll(ctx)
    var days = all.days
    days[draft.day] = {
      mood: draft.mood, energy: draft.energy,
      tags: draft.tags || [], body: draft.body || '', tomorrow: draft.tomorrow || []
    }
    var keys = Object.keys(days)
    if (keys.length > DRAFTS_MAX) {
      keys.sort()
      for (var i = 0; i < keys.length - DRAFTS_MAX; i++) delete days[keys[i]]
    }
    keepSet(ctx, K_DRAFT, { day: draft.day, days: days })
  }
  function draftDrop(ctx, day) {
    var all = draftsAll(ctx)
    if (all.days[day]) {
      delete all.days[day]
      keepSet(ctx, K_DRAFT, { day: all.day, days: all.days })
    }
  }
  function draftEmpty(d) {
    return !flat(d.body) && d.mood == null && d.energy == null &&
      !(d.tags || []).length && !(d.tomorrow || []).filter(function (t) { return flat(t) }).length
  }

  /* ══════════════ 5. 实体层：复盘 reviews ══════════════ */

  function linesOf(v, max) {
    var arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/\r?\n/)
    var out = []
    for (var i = 0; i < arr.length && out.length < (max || 12); i++) {
      var s = flat(arr[i]).slice(0, 300)
      if (s) out.push(s)
    }
    return out
  }

  function normReview(x) {
    if (!x || typeof x !== 'object') return null
    var kind = x.kind === 'month' ? 'month' : 'week'
    var s = String(x.startDay || ''), e = String(x.endDay || '')
    if (!isDay(s) || !isDay(e)) return null
    if (s > e) { var t = s; s = e; e = t }
    return {
      id: String(x.id || uid('r')),
      kind: kind,
      startDay: s,
      endDay: e,
      wins: linesOf(x.wins, 12),
      blockers: linesOf(x.blockers, 12),
      nextFocus: flat(x.nextFocus).slice(0, 200),
      createdAt: num(x.createdAt, nowTs()),
      updatedAt: num(x.updatedAt, nowTs())
    }
  }

  function reviewsGet(ctx) {
    var arr = dataGet(ctx, K_REVIEWS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < REVIEWS_MAX; i++) {
      var r = normReview(arr[i])
      if (r) out.push(r)
    }
    out.sort(function (a, b) { return String(b.endDay).localeCompare(String(a.endDay)) })
    return out
  }
  function reviewsSave(ctx, list) {
    var out = (list || []).slice(0, REVIEWS_MAX)
    out.sort(function (a, b) { return String(b.endDay).localeCompare(String(a.endDay)) })
    dataSet(ctx, K_REVIEWS, out)
    return out
  }
  function upsertReview(list, r) {
    var out = [], hit = false
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === r.id) { out.push(r); hit = true }
      else out.push(list[i])
    }
    if (!hit) out.unshift(r)
    return out
  }
  function findReview(list, id) {
    for (var i = 0; i < (list || []).length; i++) if (list[i].id === id) return list[i]
    return null
  }
  function reviewLabel(r) { return (r.kind === 'month' ? '月复盘' : '周复盘') + ' · ' + r.startDay.slice(5) + ' ~ ' + r.endDay.slice(5) }

  /** 区间统计：只统计区间内真实存在的 entries / snaps，不插值、不估算 */
  function windowStats(ctx, a, b) {
    var span = Math.max(1, daysBetween(a, b) + 1)
    var ents = entriesIn(ctx, a, b)
    var snaps = snapsGet(ctx).filter(function (s) { return s.day >= a && s.day <= b })
    var moods = [], energies = [], done = 0, total = 0
    ents.forEach(function (e) {
      if (e.mood != null) moods.push(e.mood)
      if (e.energy != null) energies.push(e.energy)
    })
    snaps.forEach(function (s) { done += num(s.done); total += num(s.total) })
    return {
      start: a, end: b, days: span, wrote: ents.length,
      moodAvg: avgOf(moods), energyAvg: avgOf(energies), moodN: moods.length, energyN: energies.length,
      done: done, total: total, snapDays: snaps.length, entries: ents
    }
  }
  function reviewStats(ctx, a, b) {
    var st = windowStats(ctx, a, b)
    var span = Math.max(1, daysBetween(a, b))
    var pb = shiftDay(a, -1)
    var pa = shiftDay(pb, -span)
    st.prev = windowStats(ctx, pa, pb)
    st.prevRange = { start: pa, end: pb }
    return st
  }
  function fmt1(v) { return v == null ? '—' : (Math.round(v * 10) / 10) }

  /* ══════════════ 6. 实体层：状态快照 snaps（由 dbHistory 迁移） ══════════════ */

  function normSnap(x) {
    if (!x || typeof x !== 'object') return null
    var at = num(x.at, 0)
    var day = isDay(x.day) ? x.day : (at ? dkey(at) : '')
    if (!day) return null
    var mood = numOrNull(x.mood)
    var energy = numOrNull(x.energy)
    return {
      day: day,
      at: at || new Date(day + 'T00:00:00').getTime(),
      left: num(x.left), streak: num(x.streak),
      done: num(x.done), total: num(x.total),
      mood: mood == null ? null : clamp(mood, 0, 10, 5),
      energy: energy == null ? null : clamp(energy, 0, 10, 5),
      moodNote: flat(x.moodNote || '')
    }
  }
  function snapsGet(ctx) {
    var arr = dataGet(ctx, K_SNAPS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < SNAPS_MAX; i++) {
      var s = normSnap(arr[i])
      if (s) out.push(s)
    }
    out.sort(byDayAsc)
    return out
  }
  function snapsSave(ctx, list) {
    var out = (list || []).slice(-SNAPS_MAX)
    out.sort(byDayAsc)
    dataSet(ctx, K_SNAPS, out)
    return out
  }

  /**
   * 记一条今天的快照。心情 / 精力优先取今天的日志 —— 日志是用户亲手写的，
   * 比 Store 里的分数更接近事实；日志没写才回落到 Store.mental。
   */
  function snapRecord(ctx, force) {
    var d = stats(ctx)
    var day = todayKey(ctx)
    var arr = snapsGet(ctx)
    var last = arr.length ? arr[arr.length - 1] : null
    if (last && last.day === day && !force) return arr
    var ent = entryOfDay(entriesGet(ctx), day)
    var rec = normSnap({
      day: day, at: d.at, left: d.left, streak: d.streak,
      done: d.done, total: d.total,
      mood: ent && ent.mood != null ? ent.mood : (d.mood && d.mood.mood != null ? d.mood.mood : null),
      energy: ent && ent.energy != null ? ent.energy : null
    })
    if (!rec) return arr
    if (last && last.day === day) arr[arr.length - 1] = rec
    else arr.push(rec)
    return snapsSave(ctx, arr)
  }
  /** 兼容旧调用名（查询/面板历史上用 historyGet/historySave 指快照） */
  function historyGet(ctx) { return snapsGet(ctx) }

  /* ══════════════ 7. 分析（基于快照，样本不足就说不足） ══════════════ */

  function trendOf(hist, days, field) {
    var map = {}
    ;(hist || []).forEach(function (x) { map[x.day] = x[field] })
    var out = []
    var base = todayKey(null)
    for (var i = days - 1; i >= 0; i--) {
      var k = shiftDay(base, -i)
      out.push({ day: k, v: map[k] == null ? null : num(map[k]), has: map[k] != null })
    }
    return out
  }
  function avgOf(vals) {
    var xs = (vals || []).filter(function (x) { return x != null })
    return xs.length ? xs.reduce(function (a, b) { return a + b }, 0) / xs.length : null
  }
  function deltaOf(hist, field) {
    var a = avgOf(hist.slice(-7).map(function (x) { return x[field] }))
    var b = avgOf(hist.slice(-14, -7).map(function (x) { return x[field] }))
    if (a == null || b == null) return null
    return Math.round((a - b) * 10) / 10
  }
  function milestoneOf(left) {
    var found = null
    MILESTONES.forEach(function (n) { if (left <= n && (found == null || n < found.n)) found = { n: n, left: left } })
    return found
  }
  function insightsOf(d, hist, cfg) {
    cfg = cfg || cfgGet(null)
    var out = []
    var dm = deltaOf(hist, 'mood')
    if (dm != null && Math.abs(dm) >= 0.5) {
      out.push({ level: dm > 0 ? 'good' : 'warn', title: dm > 0 ? '心情在回升' : '心情在往下走',
        body: '近 7 天平均 ' + (dm > 0 ? '高' : '低') + ' ' + Math.abs(dm) + ' 分（对比前 7 天）。先看是否和任务压力同步变化。' })
    }
    var dd = deltaOf(hist, 'done')
    if (dd != null && dd < -0.5 && d.total >= cfg.taskGoal) {
      out.push({ level: 'warn', title: '每日完成任务数在下降', body: '近 7 天平均少完成 ' + Math.abs(dd) + ' 项。更可能是任务堆得太大，而不是偷懒。' })
    }
    if (d.mood && num(d.mood.mood) <= 4) {
      out.push({ level: 'warn', title: '今天心情偏低', body: '当前记录 ' + num(d.mood.mood) + '/10。低分日先把任务切小，别硬上难题。' })
    }
    if (d.left > 0 && d.left <= 7) {
      out.push({ level: 'info', title: '进入最后一周', body: '距初试 ' + d.left + ' 天。这个阶段查漏比刷新题更重要。' })
    }
    if (d.streak >= 7) {
      out.push({ level: 'good', title: '连续打卡 ' + d.streak + ' 天', body: '节奏已经稳了，继续按原计划走，别临时改打法。' })
    }
    if (!out.length) {
      out.push({ level: 'info', title: '还没有足够历史可判断', body: '每天记一条快照，' + Math.max(0, 4 - hist.length) + ' 天后这里会给出有依据的变化判断。' })
    }
    return out.slice(0, 6)
  }

  /* ══════════════ 8. 撤销（只保留最近一次） ══════════════ */

  function undoGet(ctx) {
    var u = dataGet(ctx, K_UNDO, null)
    if (!u || !Array.isArray(u.items) || !u.items.length) return null
    return {
      at: num(u.at),
      type: u.type === 'reviews' ? 'reviews' : 'entries',
      label: flat(u.label) || '删除',
      items: u.type === 'reviews'
        ? u.items.map(normReview).filter(Boolean)
        : u.items.map(normEntry).filter(Boolean)
    }
  }
  function undoSet(ctx, type, items, label) {
    if (!items || !items.length) return null
    return dataSet(ctx, K_UNDO, { at: nowTs(), type: type, items: items, label: label || '删除' })
  }
  function undoClear(ctx) { dataSet(ctx, K_UNDO, null) }
  function restoreUndo(ctx) {
    var u = undoGet(ctx)
    if (!u || !u.items.length) return 0
    if (u.type === 'reviews') {
      var list = reviewsGet(ctx)
      u.items.forEach(function (r) { list = upsertReview(list, r) })
      reviewsSave(ctx, list)
    } else {
      var ents = entriesGet(ctx)
      u.items.forEach(function (e) { ents = upsertEntry(ents, e) })
      entriesSave(ctx, ents)
    }
    undoClear(ctx)
    return u.items.length
  }

  /* ══════════════ 9. AI 状态教练 ══════════════ */

  function coachKey(hist) {
    var last = hist.length ? hist[hist.length - 1] : null
    return (last ? last.day : 'none') + '|' + hist.length
  }
  function coachGet(ctx) {
    var got = dataGet(ctx, K_COACH, null)
    return (got && typeof got === 'object' && got.at) ? got : null
  }
  function coachSave(ctx, o) { return dataSet(ctx, K_COACH, o) }
  function aiReady(ctx) {
    try { return !!(ctx && ctx.ai && typeof ctx.ai.has === 'function' && ctx.ai.has()) } catch (e) { return false }
  }

  function coachInput(S) {
    var hist = S.snaps.slice(-10)
    var lines = []
    lines.push('逐日快照（日期|剩余天数|任务完成/总数|心情分|精力分）：')
    hist.forEach(function (r) {
      lines.push(r.day + '|' + num(r.left) + '|' + num(r.done) + '/' + num(r.total)
        + '|' + (r.mood == null ? '未记录' : num(r.mood))
        + '|' + (r.energy == null ? '未记录' : num(r.energy)))
    })
    var today = S.d
    lines.push('')
    lines.push('当前：距考研 ' + today.left + ' 天，连续打卡 ' + today.streak + ' 天，'
      + '今日任务 ' + today.done + '/' + today.total + '，今日心情 '
      + (today.mood && today.mood.mood != null ? num(today.mood.mood) + '/10' : '未记录') + '。')
    return lines.join(NL())
  }

  function askCoach(ctx, root, S) {
    if (!aiReady(ctx)) { S.coachErr = '还没配置 AI：去「设置 → AI 接口」填好后重试。'; render(root, ctx, S); return }
    if (S.coachBusy) return
    S.coachBusy = true; S.coachErr = ''
    render(root, ctx, S)
    var sys = '你是考研状态教练。用户给你逐日快照：剩余天数、任务完成数、心情分（0-10）、精力分（0-10）。'
      + '你要判断的是**状态趋势**，不是学习量。只输出 JSON，不要 markdown：'
      + '{"state":"当前状态判断（≤30字，如「任务在推但情绪在掉」）",'
      + '"evidence":"支撑这个判断的具体数字（1-2句，必须引用快照里的值）",'
      + '"risk":"如果这样下去最可能出什么问题（1-2句）",'
      + '"plan":["接下来两天怎么安排，2-3条，要具体到时段或任务类型"]}'
      + '严格纪律：心情/精力未记录时不许猜；数据少于 4 天就说"样本不足"，不要编趋势；'
      + '不许写"调整心态""保持积极"这类无法执行的话；plan 要能当天照做。'
    var usr = coachInput(S) + NL() + NL() + '请给出状态判断与这两天怎么安排。'
    try {
      ctx.ai.json(sys, usr, { ctx: 'plugin.ai' }).then(function (r) {
        S.coachBusy = false
        var o = (r && typeof r === 'object') ? r : {}
        if (!o.state && !o.evidence) {
          S.coachErr = 'AI 这次没给出可用结果（结构不完整）。可以再点一次。'
          render(root, ctx, S); return
        }
        var rec = {
          at: Date.now(), key: coachKey(S.snaps),
          state: String(o.state || ''), evidence: String(o.evidence || ''),
          risk: String(o.risk || ''),
          plan: Array.isArray(o.plan) ? o.plan.map(String).slice(0, 4) : []
        }
        coachSave(ctx, rec)
        S.coach = rec
        render(root, ctx, S)
      }).catch(function (e) {
        S.coachBusy = false
        S.coachErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 80)
        render(root, ctx, S)
      })
    } catch (e) {
      S.coachBusy = false
      S.coachErr = 'AI 调用异常：' + String((e && e.message) || e).slice(0, 80)
      render(root, ctx, S)
    }
  }

  function viewCoach(ctx, S) {
    var out = []
    var r = S.coach
    var stale = r && r.key !== coachKey(S.snaps)
    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<h4 style="margin:0">' + I('cpBrain', 'AI') + ' 状态教练</h4>'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="ai-coach">' + (S.coachBusy ? '判断中…' : (r ? '重新判断' : '看我现在状态')) + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">需先配置 AI</button>')
      + '</div>')
    if (!aiReady(ctx)) {
      out.push('<div class="' + NS + 'note info"><div><b>这个视图需要 AI</b>'
        + '今日 / 日报 / 时间线 / 复盘 / 快照 / 节律 / 里程全部本地可用，不配 AI 也能用。'
        + '状态教练只是把心情与任务趋势交给模型判断"该松还是该紧"。</div></div>')
    }
    if (S.coachErr) out.push('<div class="' + NS + 'note warn"><div><b>没能判断</b>' + esc(S.coachErr) + '</div></div>')
    if (r) {
      if (stale) out.push('<div class="' + NS + 'note info"><div><b>基于旧快照</b>数据变了，建议重新判断一次。</div></div>')
      out.push('<div class="' + NS + 'note ' + (num(S.d.mood && S.d.mood.mood) <= 4 ? 'warn' : 'good') + '" style="border-left-width:4px">'
        + '<div><b>' + esc(r.state || '—') + '</b>' + esc(r.evidence || '') + '</div></div>')
      if (r.risk) out.push('<div class="' + NS + 'note warn"><div><b>要留意的风险</b>' + esc(r.risk) + '</div></div>')
      if (r.plan.length) {
        out.push('<h4 style="margin:12px 0 6px;font-size:12.5px">接下来两天</h4>'
          + r.plan.map(function (x, i) {
            return '<div class="' + NS + 'entry"><span>' + (i + 1) + '. ' + esc(x) + '</span></div>'
          }).join(''))
      }
      out.push('<p class="' + NS + 'sub" style="font-size:11px;margin-top:10px">生成于 '
        + esc(timeText(r.at)) + '</p>')
    } else if (aiReady(ctx) && !S.coachBusy) {
      out.push('<div class="' + NS + 'sub">还没有判断。点右上角，AI 会读最近 10 天的心情与任务趋势，'
        + '判断你现在的状态该松还是该紧。</div>')
    }
    out.push('</section>')
    out.push('<section class="' + NS + 'card"><h4>送进 AI 的是什么</h4>'
      + '<p class="' + NS + 'sub" style="margin:0;line-height:1.8;font-size:11.5px">'
      + '只发日期、剩余天数、任务完成数、心情分数、精力分数。**不发日志正文、不发标签原文、不发任务标题**。'
      + '判断结果存本机，最多一份。</p></section>')
    return out.join('')
  }

  /* ══════════════ 10. 样式 ══════════════ */

  var CSS = [
    '.' + NS + 'page{display:flex;flex-direction:column;gap:12px;max-width:1100px;margin:0 auto}',
    '.' + NS + 'panel{display:flex;flex-direction:column;gap:5px;font-size:12px}',
    '.' + NS + 'hero{border-radius:14px;padding:18px;background:var(--glass-bg);border:1px solid var(--line);text-align:center;position:relative;overflow:hidden}',
    '.' + NS + 'hero:after{content:"";position:absolute;left:50%;top:-80px;transform:translateX(-50%);width:240px;height:180px;border-radius:50%;background:radial-gradient(circle,var(--danger,#d9534f),transparent 70%);opacity:.08;pointer-events:none}',
    '.' + NS + 'days{font-size:46px;font-weight:600;color:var(--danger,#d9534f);line-height:1.15;position:relative}',
    '.' + NS + 'hero p{margin:5px 0 0;color:var(--text-secondary);font-size:12.5px}',
    '.' + NS + 'quote{font-size:12px;color:var(--text-secondary);line-height:1.7;margin-top:10px !important}',
    '.' + NS + 'tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:8px}',
    '.' + NS + 'tab{border:1px solid var(--line);background:transparent;color:var(--text-secondary);border-radius:9px;padding:6px 13px;font-size:12px;cursor:pointer;transition:.16s}',
    '.' + NS + 'tab.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}',
    '.' + NS + 'card{border:1px solid var(--line);border-radius:12px;padding:13px 15px;background:var(--glass-bg)}',
    '.' + NS + 'card h4{margin:0 0 9px;font-size:13px;display:flex;align-items:center;gap:7px}',
    '.' + NS + 'num{font-size:22px;font-weight:600;line-height:1.25}',
    '.' + NS + 'sub{font-size:11.5px;color:var(--text-secondary);line-height:1.7}',
    '.' + NS + 'bar{height:8px;border-radius:8px;background:var(--chart-track,var(--line));overflow:hidden;margin-top:8px}',
    '.' + NS + 'bar i{display:block;height:100%;background:var(--ok,#2e9e5b);border-radius:8px;transition:width .25s}',
    '.' + NS + 'task{display:flex;justify-content:space-between;gap:9px;font-size:12px;padding:6px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'task:last-child{border-bottom:0}',
    '.' + NS + 'task span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-secondary)}',
    '.' + NS + 'note{display:flex;gap:8px;padding:9px 11px;border-radius:10px;margin-bottom:8px;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.7}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue)}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'field{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px}',
    '.' + NS + 'field:last-child{border-bottom:0}',
    '.' + NS + 'field input,.db-field textarea{border:1px solid var(--line);border-radius:8px;background:var(--bg-muted,var(--glass-bg));color:var(--text-primary);padding:6px 9px;font-size:12px;font-family:inherit}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn:disabled{opacity:.45;cursor:not-allowed}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.danger{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'btn.sm{padding:3px 9px;font-size:11px}',
    '.' + NS + 'ic{display:inline-flex;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '.' + NS + 'spark{display:flex;align-items:flex-end;gap:3px;height:34px;margin-top:8px}',
    '.' + NS + 'spark i{flex:1;background:var(--accent-text);opacity:.7;border-radius:2px 2px 0 0;min-height:2px}',
    /* ── 表单 ── */
    '.' + NS + 'form{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--glass-bg)}',
    '.' + NS + 'fl{margin-bottom:14px}',
    '.' + NS + 'fl:last-child{margin-bottom:0}',
    '.' + NS + 'fl-hd{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px;color:var(--text-secondary);margin-bottom:6px}',
    '.' + NS + 'inp{border:1px solid var(--line);border-radius:8px;background:var(--bg-muted,transparent);color:var(--text-primary);padding:7px 10px;font-size:12px;font-family:inherit;box-sizing:border-box}',
    '.' + NS + 'inp:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'inp.full{width:100%}',
    '.' + NS + 'ta{width:100%;min-height:120px;resize:vertical;line-height:1.75}',
    '.' + NS + 'scale{display:flex;gap:4px;flex-wrap:wrap}',
    '.' + NS + 'sc{min-width:31px;border:1px solid var(--line);background:transparent;color:var(--text-primary);border-radius:7px;padding:5px 0;font-size:11.5px;cursor:pointer;line-height:1.2}',
    '.' + NS + 'sc:hover{border-color:var(--accent-text)}',
    '.' + NS + 'sc.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'sc.on.low{background:var(--danger,#d9534f);border-color:var(--danger,#d9534f);color:#fff}',
    '.' + NS + 'sc.on.high{background:var(--ok,#2e9e5b);border-color:var(--ok,#2e9e5b);color:#fff}',
    '.' + NS + 'chips{display:flex;gap:5px;flex-wrap:wrap;margin:6px 0}',
    '.' + NS + 'chip{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:10.5px;color:var(--text-secondary)}',
    '.' + NS + 'chip.acc{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'chip.warn{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'chip.ok{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
    /* ── 时间线 ── */
    '.' + NS + 'list{display:flex;flex-direction:column;gap:7px}',
    '.' + NS + 'entry{display:flex;gap:9px;align-items:flex-start;border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--glass-bg)}',
    '.' + NS + 'entry.sel{border-color:var(--accent-text);box-shadow:0 0 0 1px var(--accent-text) inset}',
    '.' + NS + 'entry-main{flex:1;min-width:0;cursor:pointer}',
    '.' + NS + 'entry-main:hover b{color:var(--accent-text)}',
    '.' + NS + 'entry-hd{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;font-size:12.5px}',
    '.' + NS + 'entry-hd b{font-weight:600}',
    '.' + NS + 'entry-bd{font-size:11.5px;color:var(--text-secondary);line-height:1.65;margin-top:3px;white-space:pre-wrap;word-break:break-word;max-height:46px;overflow:hidden}',
    '.' + NS + 'entry-ft{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:10.5px;color:var(--text-secondary);margin-top:5px}',
    '.' + NS + 'entry-side{display:flex;flex-direction:column;gap:4px}',
    '.' + NS + 'bodytxt{white-space:pre-wrap;word-break:break-word;line-height:1.85;font-size:12.5px}',
    '.' + NS + 'tom{display:flex;flex-direction:column;gap:4px;font-size:12px}',
    '.' + NS + 'tom div{display:flex;gap:6px;align-items:baseline}',
    '.' + NS + 'toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}',
    '.' + NS + 'pager{display:flex;gap:6px;align-items:center;justify-content:center;margin-top:10px;font-size:11.5px;color:var(--text-secondary)}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.9;padding:16px 8px;text-align:center}',
    '.' + NS + 'stat{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:10px}',
    '.' + NS + 'stat div{border:1px solid var(--line);border-radius:10px;padding:8px 10px}',
    '.' + NS + 'stat b{display:block;font-size:17px;line-height:1.3}',
    '.' + NS + 'stat span{font-size:10.5px;color:var(--text-secondary)}',
    '@media(max-width:820px){.' + NS + 'grid,.' + NS + 'stat{grid-template-columns:repeat(2,minmax(0,1fr))}}',
    'html[data-theme="night"] .' + NS + 'days{color:#f0a09a}'
  ].join(NL())

  function style(ctx) {
    try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { }
  }

  /* ══════════════ 11. 视图：今日 ══════════════ */

  function sparkline(vals, max) {
    if (!vals.length) return ''
    var m = Math.max.apply(null, vals.concat([max || 0, 0.01]))
    return '<div class="' + NS + 'spark">' + vals.map(function (v) {
      return '<i style="height:' + Math.max(2, Math.round((v == null ? 0 : v) / m * 30)) + 'px;opacity:' + (v == null ? '.25' : '.7') + '"></i>'
    }).join('') + '</div>'
  }

  function moodChip(v, label) {
    if (v == null) return '<span class="' + NS + 'chip">' + esc(label) + '未记录</span>'
    var cls = v <= 4 ? 'warn' : (v >= 8 ? 'ok' : 'acc')
    return '<span class="' + NS + 'chip ' + cls + '">' + esc(label) + ' ' + v + '/10</span>'
  }

  function viewToday(ctx, S) {
    var d = S.d
    var mile = milestoneOf(d.left)
    var today = todayKey(ctx)
    var ent = entryOfDay(S.entries, today)
    var out = []

    out.push('<div class="' + NS + 'hero"><div class="' + NS + 'days">' + d.left + '</div>'
      + '<p>距考研还有 ' + d.left + ' 天 · 连续打卡 ' + d.streak + ' 天'
      + (mile ? ' · 下个节点：' + mile.n + ' 天' : '') + '</p>'
      + '<p class="' + NS + 'quote">' + I('cpChat', '语') + ' ' + esc(d.motto) + '</p></div>')

    var m7 = avgOf(S.snaps.slice(-7).map(function (x) { return x.mood }))
    out.push('<div class="' + NS + 'grid">')
    out.push('<div class="' + NS + 'card"><h4>今日任务</h4><div class="' + NS + 'num">' + d.done + '/' + d.total + '</div>'
      + '<div class="' + NS + 'sub">完成率 ' + d.pct + '%</div><div class="' + NS + 'bar"><i style="width:' + d.pct + '%"></i></div></div>')
    out.push('<div class="' + NS + 'card"><h4>今日心情</h4><div class="' + NS + 'num">'
      + (ent && ent.mood != null ? ent.mood : (d.mood && d.mood.mood != null ? num(d.mood.mood) : '—')) + '</div>'
      + '<div class="' + NS + 'sub">' + (ent
        ? (ent.mood != null ? moodLevel(ent.mood)
          : (d.mood && d.mood.mood != null ? '日志未记；站内记录 ' + num(d.mood.mood) + '/10' : '今天日志里没记心情'))
        : esc(moodText(d.mood))) + '</div></div>')
    out.push('<div class="' + NS + 'card"><h4>今日精力</h4><div class="' + NS + 'num">'
      + (ent && ent.energy != null ? ent.energy : '—') + '</div>'
      + '<div class="' + NS + 'sub">' + (ent && ent.energy != null ? moodLevel(ent.energy) : '今天还没记录精力') + '</div></div>')
    out.push('<div class="' + NS + 'card"><h4>近 7 天心情</h4><div class="' + NS + 'num">'
      + (m7 == null ? '—' : fmt1(m7)) + '</div>'
      + '<div class="' + NS + 'sub">' + (m7 == null ? '还没有可平均的分数' : '按有记录的天数平均') + '</div>'
      + sparkline(trendOf(S.snaps, 7, 'mood').map(function (x) { return x.v }), 10) + '</div>')
    out.push('</div>')

    /* 今日日报 */
    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">'
      + '<h4 style="margin:0">' + I('cpPencil', '记') + ' 今天的日报</h4>'
      + '<span class="' + NS + 'chips" style="margin:0">'
      + (ent ? '<span class="' + NS + 'chip ok">已记录</span>' : '<span class="' + NS + 'chip warn">还没写</span>')
      + '<span class="' + NS + 'chip">' + esc(dayLabel(today)) + '</span></span></div>')

    if (ent) {
      out.push('<div class="' + NS + 'chips" style="margin-top:8px">'
        + moodChip(ent.mood, '心情') + moodChip(ent.energy, '精力')
        + ent.tags.map(function (t) { return '<span class="' + NS + 'chip">' + esc(t) + '</span>' }).join('')
        + '</div>')
      out.push('<div class="' + NS + 'bodytxt" style="margin-top:6px">'
        + (flat(ent.body) ? esc(trunc(ent.body, 260)) : '<span class="' + NS + 'sub">正文还没写。</span>') + '</div>')
      if (ent.tomorrow.length) {
        out.push('<div style="margin-top:9px"><div class="' + NS + 'sub" style="margin-bottom:3px">明日三件事</div>'
          + '<div class="' + NS + 'tom">' + ent.tomorrow.map(function (t, i) {
            return '<div><span class="' + NS + 'chip acc">' + (i + 1) + '</span><span>' + esc(t) + '</span></div>'
          }).join('') + '</div></div>')
      }
      out.push('<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="g-open" data-v="' + esc(today) + '">继续写 / 修改</button>'
        + '<button class="' + NS + 'btn" data-act="tab" data-v="timeline">去时间线</button>'
        + '<span class="' + NS + 'sub" style="align-self:center">上次保存 ' + esc(timeText(ent.updatedAt)) + '</span>'
        + '</div>')
    } else {
      out.push('<p class="' + NS + 'sub" style="margin:6px 0 0">今天还什么都没写。'
        + '心情 / 精力可以只记一个分数，正文和明日三件事留空也行 —— 日志是给你自己看的，不是交作业。</p>')
      out.push('<div class="' + NS + 'chips" style="margin-top:8px"><span class="' + NS + 'sub">快记一个心情：</span>'
        + [2, 4, 6, 8, 10].map(function (n) {
          return '<button class="' + NS + 'btn sm" data-act="q-mood" data-v="' + n + '">' + n + ' 分</button>'
        }).join('') + '</div>')
      out.push('<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="g-open" data-v="' + esc(today) + '">写今天的日报</button>'
        + '<button class="' + NS + 'btn" data-act="g-open" data-v="' + esc(shiftDay(today, -1)) + '">补记昨天</button>'
        + '</div>')
    }
    out.push('</section>')

    out.push('<div class="' + NS + 'grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">'
      + '<div class="' + NS + 'card"><h4>日志条数</h4><div class="' + NS + 'num">' + S.entries.length + '</div>'
      + '<div class="' + NS + 'sub">已写过的天数</div></div>'
      + '<div class="' + NS + 'card"><h4>复盘</h4><div class="' + NS + 'num">' + S.reviews.length + '</div>'
      + '<div class="' + NS + 'sub">周 / 月复盘</div>'
      + '<div class="' + NS + 'acts" style="margin-top:6px"><button class="' + NS + 'btn sm" data-act="tab" data-v="review">去复盘</button></div></div>'
      + '<div class="' + NS + 'card"><h4>待办</h4><div class="' + NS + 'num">' + d.open.length + '</div>'
      + '<div class="' + NS + 'sub">未完成任务</div></div>'
      + '</div>')

    out.push('<section class="' + NS + 'card"><h4>接下来</h4>'
      + (d.open.length ? d.open.slice(0, 12).map(function (t) {
        return '<div class="' + NS + 'task"><span>' + esc(t.text || t.desc || '(未命名任务)') + '</span><b>' + esc(t.subject || '') + '</b></div>'
      }).join('') : '<div class="' + NS + 'sub">当前没有未完成的任务。可以去排程页安排今天的学习。</div>')
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="go" data-v="dashboard">去仪表盘</button>'
      + '<button class="' + NS + 'btn" data-act="go" data-v="focus">去专注</button>'
      + '<button class="' + NS + 'btn" data-act="go" data-v="scheduler">去排程</button>'
      + '<button class="' + NS + 'btn" data-act="record-force">记录今日快照</button>'
      + '</div></section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '判') + ' 从历史里读出的变化</h4>'
      + S.insights.map(function (x) {
        return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>' + esc(x.body) + '</div></div>'
      }).join('') + '</section>')
    return out.join('')
  }

  /* ══════════════ 12. 视图：日报编辑器（任意一天） ══════════════ */

  function scaleHTML(act, cur, lowHigh) {
    var out = ['<div class="' + NS + 'scale">']
    for (var i = 0; i <= 10; i++) {
      var cls = 'sc'
      if (cur === i) {
        cls += ' on'
        if (lowHigh) cls += i <= 4 ? ' low' : (i >= 8 ? ' high' : '')
      }
      out.push('<button type="button" class="' + NS + cls + '" data-act="' + act + '" data-v="' + i + '">' + i + '</button>')
    }
    out.push('</div>')
    return out.join('')
  }

  function viewWrite(ctx, S) {
    var d = S.draft || draftFromEntry(null, todayKey(ctx))
    var exists = !!entryOfDay(S.entries, d.day)
    var today = todayKey(ctx)
    var out = []

    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">'
      + '<h4 style="margin:0">' + I('cpPencil', '写') + ' 日报 · ' + esc(dayLabel(d.day)) + '</h4>'
      + '<span class="' + NS + 'chips" style="margin:0">'
      + (exists ? '<span class="' + NS + 'chip ok">这一天已记录</span>' : '<span class="' + NS + 'chip warn">新的一天</span>')
      + (d.day === today ? '<span class="' + NS + 'chip acc">今天</span>' : '<span class="' + NS + 'chip">补记</span>')
      + '</span></div>')

    out.push('<div class="' + NS + 'toolbar" style="margin-top:10px">'
      + '<button class="' + NS + 'btn sm" data-act="w-prev">前一天</button>'
      + '<input class="' + NS + 'inp" type="date" data-act="w-day" value="' + esc(d.day) + '" style="width:150px">'
      + '<button class="' + NS + 'btn sm" data-act="w-next">后一天</button>'
      + '<button class="' + NS + 'btn sm" data-act="w-today">回到今天</button>'
      + '<span class="' + NS + 'sub">可以直接选任意日子补记 —— 时间线里也能点进来。</span>'
      + '</div>')

    out.push('<div class="' + NS + 'form">')

    out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>心情（0-10，可不记）</span>'
      + '<span data-reg="mood-hint">' + (d.mood == null ? '未记录' : d.mood + ' 分 · ' + moodLevel(d.mood)) + '</span></div>'
      + '<div data-reg="mood-scale">' + scaleHTML('w-mood', d.mood, true) + '</div>'
      + '<div style="margin-top:5px"><button class="' + NS + 'btn sm" data-act="w-clear-mood">清空心情（回到未记录）</button></div></div>')

    out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>精力（0-10，可不记）</span>'
      + '<span data-reg="energy-hint">' + (d.energy == null ? '未记录' : d.energy + ' 分 · ' + moodLevel(d.energy)) + '</span></div>'
      + '<div data-reg="energy-scale">' + scaleHTML('w-energy', d.energy, true) + '</div>'
      + '<div style="margin-top:5px"><button class="' + NS + 'btn sm" data-act="w-clear-energy">清空精力（回到未记录）</button></div></div>')

    out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>标签（空格或逗号分隔，最多 ' + TAGS_MAX + ' 个）</span></div>'
      + '<input class="' + NS + 'inp full" data-act="w-tags" value="' + esc(d.tags.join(' ')) + '" placeholder="如 数学 真题 状态差">'
      + '</div>')

    out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>今天怎么样（正文）</span>'
      + '<span data-reg="w-body-n">' + String(d.body || '').length + ' / ' + BODY_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="w-body" placeholder="做了什么、卡在哪、想到了什么。不用写得好看，写清楚就行。">'
      + esc(d.body || '') + '</textarea></div>')

    out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>明日三件事（最多 3 条，留空也行）</span></div>')
    for (var i = 0; i < TOMORROW_MAX; i++) {
      out.push('<div style="display:flex;gap:7px;align-items:center;margin-bottom:5px">'
        + '<span class="' + NS + 'chip acc">' + (i + 1) + '</span>'
        + '<input class="' + NS + 'inp" style="flex:1" data-act="w-tom" data-i="' + i + '" value="' + esc(tomorrowAt(d, i)) + '" placeholder="明天要推进的一件事">'
        + '</div>')
    }
    out.push('</div>')

    out.push('<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="w-save">保存</button>'
      + '<button class="' + NS + 'btn" data-act="w-save-back">保存并回时间线</button>'
      + '<button class="' + NS + 'btn danger" data-act="w-del"' + (exists ? '' : ' disabled') + '>删除这一天</button>'
      + '</div>')

    out.push('<p class="' + NS + 'sub" style="margin:10px 0 0">'
      + '写一半切走不会丢：每天各存一份草稿，回来接着写。'
      + (d.day === today ? '保存今天的日报时，心情分数会同步到站内 mental 记录（与设置页同源）。' : '历史日期只写日志，不改站内记录。')
      + '</p>')
    out.push('</div></section>')
    return out.join('')
  }

  /* ══════════════ 13. 视图：时间线 ══════════════ */

  function tlFiltered(S) {
    var list = searchEntries(S.entries, S.tlQ)
    var f = S.tlFilter
    if (f === 'body') list = list.filter(function (e) { return !!flat(e.body) })
    else if (f === 'tags') list = list.filter(function (e) { return e.tags.length > 0 })
    else if (f === 'low') list = list.filter(function (e) { return e.mood != null && e.mood <= 4 })
    else if (f === 'plan') list = list.filter(function (e) { return e.tomorrow.length > 0 })
    list.sort(function (a, b) { return String(b.day).localeCompare(String(a.day)) })
    return list
  }

  function timelineList(ctx, S) {
    var list = tlFiltered(S)
    var pages = Math.max(1, Math.ceil(list.length / PAGE_DEF))
    var page = clamp(S.tlPage, 0, pages - 1, 0)
    var slice = list.slice(page * PAGE_DEF, page * PAGE_DEF + PAGE_DEF)
    var out = []

    if (!S.entries.length) {
      out.push('<div class="' + NS + 'empty"><b>日志还是空的。</b><br>'
        + '去「今日」或「写日报」写下第一条 —— 只要一个心情分数也算。<br>'
        + '写过的每一天都能回来改，也能按正文 / 标签搜。</div>')
      return out.join('')
    }
    if (!list.length) {
      out.push('<div class="' + NS + 'empty">当前条件下一条都没有。换个关键词，或把筛选切回「全部」。</div>')
      return out.join('')
    }

    out.push('<div class="' + NS + 'list">')
    slice.forEach(function (e) {
      var on = !!S.tlSel[e.day]
      out.push('<div class="' + NS + 'entry' + (on ? ' sel' : '') + '">'
        + '<input type="checkbox" data-act="tl-sel" data-id="' + esc(e.day) + '"' + (on ? ' checked' : '')
        + ' style="margin-top:4px;cursor:pointer" aria-label="选择 ' + esc(e.day) + '">'
        + '<div class="' + NS + 'entry-main" data-act="tl-open" data-id="' + esc(e.day) + '">'
        + '<div class="' + NS + 'entry-hd"><b>' + esc(e.day) + '</b>'
        + '<span class="' + NS + 'sub">' + esc(weekdayName(e.day)) + '</span>'
        + (e.mood == null ? '<span class="' + NS + 'chip">心情 —</span>' : '<span class="' + NS + 'chip ' + (e.mood <= 4 ? 'warn' : (e.mood >= 8 ? 'ok' : 'acc')) + '">心情 ' + e.mood + '</span>')
        + (e.energy == null ? '' : '<span class="' + NS + 'chip">精力 ' + e.energy + '</span>')
        + e.tags.map(function (t) { return '<span class="' + NS + 'chip">' + esc(t) + '</span>' }).join('')
        + '</div>'
        + '<div class="' + NS + 'entry-bd">' + esc(trunc(e.body, 120) || '（只记了分数，没写正文）') + '</div>'
        + '<div class="' + NS + 'entry-ft">'
        + (e.tomorrow.length ? '<span>明日计划 ' + e.tomorrow.length + ' 条</span>' : '<span>没写明日计划</span>')
        + '<span>更新 ' + esc(timeText(e.updatedAt)) + '</span>'
        + '</div></div>'
        + '<div class="' + NS + 'entry-side">'
        + '<button class="' + NS + 'btn sm" data-act="tl-open" data-id="' + esc(e.day) + '">编辑</button>'
        + '<button class="' + NS + 'btn sm danger" data-act="tl-del" data-id="' + esc(e.day) + '">删除</button>'
        + '</div></div>')
    })
    out.push('</div>')

    if (pages > 1) {
      out.push('<div class="' + NS + 'pager">'
        + '<button class="' + NS + 'btn sm" data-act="tl-page" data-v="-1"' + (page === 0 ? ' disabled' : '') + '>上一页</button>'
        + '<span>' + (page + 1) + ' / ' + pages + '（共 ' + list.length + ' 天）</span>'
        + '<button class="' + NS + 'btn sm" data-act="tl-page" data-v="1"' + (page >= pages - 1 ? ' disabled' : '') + '>下一页</button>'
        + '</div>')
    }
    return out.join('')
  }

  function viewTimeline(ctx, S) {
    var list = tlFiltered(S)
    var selN = Object.keys(S.tlSel).length
    var out = []

    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<h4 style="margin:0">' + I('barChart', '线') + ' 时间线</h4>'
      + '<span class="' + NS + 'chips" style="margin:0"><span class="' + NS + 'chip">共 ' + S.entries.length + ' 天</span>'
      + '<span class="' + NS + 'chip" data-reg="tl-count">' + list.length + ' 条匹配</span></span></div>')

    out.push('<div class="' + NS + 'toolbar" style="margin-top:10px">'
      + '<input class="' + NS + 'inp" data-act="tl-q" placeholder="搜正文 / 标签 / 明日计划" value="' + esc(S.tlQ) + '" style="flex:1;min-width:180px">'
      + '<select class="' + NS + 'inp" data-act="tl-filter">'
      + [['all', '全部'], ['body', '有正文'], ['tags', '有标签'], ['low', '心情 ≤ 4'], ['plan', '有明日计划']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.tlFilter === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '<button class="' + NS + 'btn pri" data-act="g-open" data-v="' + esc(todayKey(ctx)) + '">写今天</button>'
      + '</div>')

    if (selN > 0) {
      out.push('<div class="' + NS + 'note info" style="margin-bottom:10px"><div><b>已选 ' + selN + ' 天</b>'
        + '<span class="' + NS + 'acts" style="margin-top:6px">'
        + '<button class="' + NS + 'btn sm danger" data-act="tl-batch-del">删除选中</button>'
        + '<button class="' + NS + 'btn sm" data-act="tl-sel-clear">取消选择</button>'
        + '</span></div></div>')
    } else if (list.length > 1) {
      out.push('<div class="' + NS + 'toolbar" style="margin-bottom:8px">'
        + '<button class="' + NS + 'btn sm" data-act="tl-sel-all">全选当前 ' + list.length + ' 天</button>'
        + '</div>')
    }

    out.push('<div data-reg="tl-list">' + timelineList(ctx, S) + '</div>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 14. 视图：复盘 ══════════════ */

  function statsHTML(ctx, r) {
    var st = reviewStats(ctx, r.startDay, r.endDay)
    var cmp = ''
    if (st.prev.wrote || st.prev.moodN || st.prev.energyN) {
      var dm = (st.moodAvg != null && st.prev.moodAvg != null) ? Math.round((st.moodAvg - st.prev.moodAvg) * 10) / 10 : null
      var de = (st.energyAvg != null && st.prev.energyAvg != null) ? Math.round((st.energyAvg - st.prev.energyAvg) * 10) / 10 : null
      var bits = []
      if (dm != null) bits.push('心情 ' + (dm > 0 ? '+' : '') + dm)
      if (de != null) bits.push('精力 ' + (de > 0 ? '+' : '') + de)
      if (bits.length) cmp = '<div class="' + NS + 'sub" style="margin-top:6px">对比上期（' + esc(st.prevRange.start) + ' ~ '
        + esc(st.prevRange.end) + '）：' + esc(bits.join('、')) + '</div>'
    }
    return '<div class="' + NS + 'stat">'
      + '<div><b>' + st.wrote + ' / ' + st.days + '</b><span>出勤（写了日报的天数）</span></div>'
      + '<div><b>' + fmt1(st.moodAvg) + '</b><span>心情均值（' + st.moodN + ' 天有分数）</span></div>'
      + '<div><b>' + fmt1(st.energyAvg) + '</b><span>精力均值（' + st.energyN + ' 天）</span></div>'
      + '<div><b>' + st.done + (st.total ? ' / ' + st.total : '') + '</b><span>任务完成（' + st.snapDays + ' 天快照）</span></div>'
      + '</div>' + cmp
  }

  function reviewCard(ctx, r) {
    var st = reviewStats(ctx, r.startDay, r.endDay)
    var out = []
    out.push('<div class="' + NS + 'entry" style="flex-direction:column;align-items:stretch">'
      + '<div style="display:flex;justify-content:space-between;gap:9px;align-items:flex-start">'
      + '<div style="flex:1;min-width:0">'
      + '<div class="' + NS + 'entry-hd"><b>' + esc(reviewLabel(r)) + '</b>'
      + '<span class="' + NS + 'chip">' + st.wrote + '/' + st.days + ' 天</span>'
      + '<span class="' + NS + 'chip">心情 ' + fmt1(st.moodAvg) + '</span>'
      + '<span class="' + NS + 'chip">精力 ' + fmt1(st.energyAvg) + '</span>'
      + '</div>')
    if (r.nextFocus) out.push('<div class="' + NS + 'sub" style="margin-top:5px">下一步：' + esc(trunc(r.nextFocus, 90)) + '</div>')
    if (r.wins.length) {
      out.push('<div class="' + NS + 'tom" style="margin-top:6px">' + r.wins.slice(0, 3).map(function (w) {
        return '<div><span class="' + NS + 'chip ok">赢</span><span>' + esc(trunc(w, 80)) + '</span></div>'
      }).join('') + (r.wins.length > 3 ? '<div class="' + NS + 'sub">… 还有 ' + (r.wins.length - 3) + ' 条</div>' : '') + '</div>')
    }
    if (r.blockers.length) {
      out.push('<div class="' + NS + 'sub" style="margin-top:4px">卡点 ' + r.blockers.length + ' 条</div>')
    }
    out.push('</div>'
      + '<div class="' + NS + 'entry-side">'
      + '<button class="' + NS + 'btn sm" data-act="rv-edit" data-id="' + esc(r.id) + '">编辑</button>'
      + '<button class="' + NS + 'btn sm" data-act="rv-md" data-id="' + esc(r.id) + '">导出 MD</button>'
      + '<button class="' + NS + 'btn sm danger" data-act="rv-del" data-id="' + esc(r.id) + '">删除</button>'
      + '</div></div></div>')
    return out.join('')
  }

  function viewReview(ctx, S) {
    var out = []
    var d = S.rDraft

    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">'
      + '<h4 style="margin:0">' + I('cpBrain', '盘') + ' 复盘</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn" data-act="rv-new" data-v="week">新建周复盘</button>'
      + '<button class="' + NS + 'btn" data-act="rv-new" data-v="month">新建月复盘</button>'
      + '</span></div>'
      + '<p class="' + NS + 'sub" style="margin:8px 0 0">'
      + '选一个周期，插件先把这个区间的日志算给你看（出勤天数 / 心情均值 / 精力均值 / 任务完成），'
      + '再写做成了什么、卡在哪、下一步押什么。统计只算真实记录，缺的天不补。</p></section>')

    if (d) {
      out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
        + '<h4 style="margin:0">' + (d.id ? '编辑复盘' : '新复盘') + '</h4>'
        + '<span class="' + NS + 'chips" style="margin:0">'
        + '<button class="' + NS + 'btn sm' + (d.kind === 'week' ? ' pri' : '') + '" data-act="rv-kind" data-v="week">周</button>'
        + '<button class="' + NS + 'btn sm' + (d.kind === 'month' ? ' pri' : '') + '" data-act="rv-kind" data-v="month">月</button>'
        + '</span></div>')

      out.push('<div class="' + NS + 'toolbar" style="margin-top:10px">'
        + '<label class="' + NS + 'sub">从</label>'
        + '<input class="' + NS + 'inp" type="date" data-act="rv-start" value="' + esc(d.startDay) + '" style="width:150px">'
        + '<label class="' + NS + 'sub">到</label>'
        + '<input class="' + NS + 'inp" type="date" data-act="rv-end" value="' + esc(d.endDay) + '" style="width:150px">'
        + '<span class="' + NS + 'chip">' + Math.max(1, daysBetween(d.startDay, d.endDay) + 1) + ' 天</span>'
        + '</div>')

      out.push('<div data-reg="rv-stats">' + statsHTML(ctx, d) + '</div>')

      out.push('<div class="' + NS + 'fl" style="margin-top:12px"><div class="' + NS + 'fl-hd"><span>做成了什么（wins，一行一条）</span></div>'
        + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="rv-wins" style="min-height:80px" placeholder="例：数学真题第二遍过完；连续 5 天 7 点起">'
        + esc((d.wins || []).join(NL())) + '</textarea></div>')
      out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>卡在哪（blockers，一行一条）</span></div>'
        + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="rv-blockers" style="min-height:80px" placeholder="例：英语阅读每次拖到晚上；下午状态明显差">'
        + esc((d.blockers || []).join(NL())) + '</textarea></div>')
      out.push('<div class="' + NS + 'fl"><div class="' + NS + 'fl-hd"><span>下一步押什么（一句话就够）</span></div>'
        + '<input class="' + NS + 'inp full" data-act="rv-focus" value="' + esc(d.nextFocus || '') + '" placeholder="例：下周只保三件事：真题、单词、早睡"></div>')

      out.push('<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="rv-save">保存复盘</button>'
        + '<button class="' + NS + 'btn" data-act="rv-cancel">取消</button>'
        + '</div></section>')
    }

    out.push('<section class="' + NS + 'card"><h4>历史复盘（' + S.reviews.length + '）</h4>')
    if (!S.reviews.length) {
      out.push('<div class="' + NS + 'empty">还没有复盘。点上面「新建周复盘」，选好周期就能看到这周的统计。</div>')
    } else {
      out.push('<div class="' + NS + 'list">' + S.reviews.map(function (r) { return reviewCard(ctx, r) }).join('') + '</div>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 15. 视图：快照 ══════════════ */

  function viewSnaps(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<h4 style="margin:0">本机快照</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn" data-act="record-force">立即记录</button>'
      + '<button class="' + NS + 'btn" data-act="export-json">导出 JSON</button>'
      + '</span></div>'
      + '<p class="' + NS + 'sub" style="margin:6px 0 0">快照是每天一条的状态投影（倒计时 / 任务 / 心情 / 精力 / 连续），'
      + '给趋势、节律和 AI 教练用。它不是日志 —— 日志是你亲手写的，快照是自动记的。</p>')
    if (!S.snaps.length) {
      out.push('<div class="' + NS + 'empty">还没有快照。每天打开插件会自动记一条，也可以点「立即记录」。</div>')
    } else {
      out.push('<table class="' + NS + 'table" style="margin-top:10px"><thead><tr><th>日期</th><th>剩余</th><th>任务</th><th>心情</th><th>精力</th><th>连续</th></tr></thead><tbody>')
      out.push(S.snaps.slice().reverse().slice(0, 90).map(function (x) {
        return '<tr><td>' + esc(x.day) + '</td><td>' + x.left + '</td><td>' + x.done + '/' + x.total
          + '</td><td>' + (x.mood == null ? '—' : x.mood + '/10')
          + '</td><td>' + (x.energy == null ? '—' : x.energy + '/10')
          + '</td><td>' + x.streak + '</td></tr>'
      }).join('') + '</tbody></table>')
      if (S.snaps.length > 90) out.push('<p class="' + NS + 'sub">界面只显示最近 90 条，导出文件是全部 ' + S.snaps.length + ' 条。</p>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 16. 视图：节律 ══════════════ */

  function viewRhythm(ctx, S) {
    var out = []
    var hist = S.snaps
    var days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    var counts = [0, 0, 0, 0, 0, 0, 0], totals = [0, 0, 0, 0, 0, 0, 0]
    hist.forEach(function (x) {
      var d = new Date(x.day + 'T00:00:00')
      if (isNaN(d.getTime())) return
      var w = d.getDay()
      counts[w]++
      totals[w] += num(x.done)
    })
    var max = Math.max.apply(null, totals.concat([1]))
    out.push('<section class="' + NS + 'card"><h4>' + I('barChart', '律') + ' 一周节律</h4>'
      + '<p class="' + NS + 'sub" style="margin:0 0 10px">'
      + '按星期几聚合快照：任务完成数的分布。样本还少时只当参考，别据此改计划。</p>'
      + '<table class="' + NS + 'table"><thead><tr><th>星期</th><th>记录天数</th><th>平均完成</th><th>分布</th></tr></thead><tbody>'
      + days.map(function (t, i) {
        var avg = counts[i] ? Math.round(totals[i] / counts[i] * 10) / 10 : 0
        var pct = Math.round(avg / max * 100)
        return '<tr><td>' + t + '</td><td>' + counts[i] + '</td><td>' + avg + '</td>'
          + '<td><div class="' + NS + 'bar" style="width:120px"><i style="width:' + pct + '%"></i></div></td></tr>'
      }).join('') + '</tbody></table></section>')
    var best = -1, worst = -1
    days.forEach(function (_, i) {
      if (!counts[i]) return
      var avg = totals[i] / counts[i]
      if (best < 0 || avg > totals[best] / counts[best]) best = i
      if (worst < 0 || avg < totals[worst] / counts[worst]) worst = i
    })
    if (best >= 0 && worst >= 0 && best !== worst) {
      out.push('<section class="' + NS + 'card"><h4>从节律里读出的</h4>'
        + '<div class="' + NS + 'note info"><div><b>' + days[best] + '完成最多，' + days[worst] + '最少</b>'
        + '（基于 ' + counts[best] + ' / ' + counts[worst] + ' 条快照）。'
        + '如果这两天的任务量差不多，差别更可能来自状态而不是能力 —— 把难任务挪到' + days[best] + '试试。</div></div>'
        + '<p class="' + NS + 'sub" style="margin:8px 0 0">这不是"你必须在哪天学习"的规定。'
        + '它只说明过去这段时间你的实际分布。</p></section>')
    }
    return out.join('')
  }

  /* ══════════════ 17. 视图：里程 ══════════════ */

  function viewJourney(ctx, S) {
    var out = []
    var d = S.d
    var mile = milestoneOf(d.left)
    var pct = d.left > 0 ? clamp(Math.round((100 - d.left) / 100 * 100), 0, 100) : 100
    out.push('<section class="' + NS + 'card"><h4>' + I('hourglass', '时') + ' 冲刺里程</h4>'
      + '<div class="' + NS + 'sub">距初试 ' + d.left + ' 天 · 已走过 ' + pct + '%（以 100 天为坐标为示意，不是精确备考进度）</div>'
      + '<div class="' + NS + 'bar" style="height:12px"><i style="width:' + pct + '%"></i></div>'
      + '<table class="' + NS + 'table" style="margin-top:12px"><thead><tr><th>节点</th><th>状态</th><th>该做</th></tr></thead><tbody>'
      + MILESTONES.map(function (n) {
        var passed = d.left <= n
        var desc = n >= 60 ? '补基础漏洞，别追难题' : n >= 30 ? '按套卷节奏练，固定时段' : n >= 14 ? '错题回炉 + 限时训练' : '只做熟悉的题，保状态'
        return '<tr><td>' + n + ' 天</td><td>' + (passed ? '已进入' : '还有 ' + (d.left - n) + ' 天') + '</td><td>' + desc + '</td></tr>'
      }).join('') + '</tbody></table>'
      + (mile ? '<p class="' + NS + 'sub">当前所处区间：' + mile.n + ' 天内。</p>' : '')
      + '</section>')
    out.push('<section class="' + NS + 'card"><h4>提醒口径</h4><p class="' + NS + 'sub" style="margin:0;line-height:1.8">'
      + '里程碑是**导航**，不是承诺：天数到了不代表你该恐慌，没到也不代表可以拖。'
      + '它只回答"现在我该把注意力放在补基础还是保状态"。</p></section>')
    return out.join('')
  }

  /* ══════════════ 18. 视图：设置 / 数据 ══════════════ */

  function viewConfig(ctx, S) {
    var c = cfgGet(ctx)
    var out = []
    out.push('<section class="' + NS + 'card"><h4>插件设置</h4>'
      + '<div class="' + NS + 'field"><label>每日一句</label><span class="' + NS + 'sub">在插件中心的配置里改（轮换 / 固定第一句 / 自定义）</span></div>'
      + '<div class="' + NS + 'field"><label>自定义那句</label>'
      + '<input data-act="custom-motto" value="' + esc(flat(dataGet(ctx, K_MOTTO, ''))) + '" style="width:58%;max-width:340px" placeholder="在配置里选「自定义」后才生效">'
      + '</div>'
      + '<div class="' + NS + 'field"><label>心情目标分</label>'
      + '<input type="number" min="0" max="10" value="' + c.moodGoal + '" data-act="cfg-mood" style="width:74px"></div>'
      + '<div class="' + NS + 'field"><label>每日任务目标</label>'
      + '<input type="number" min="0" max="50" value="' + c.taskGoal + '" data-act="cfg-task" style="width:74px"></div>'
      + '<div class="' + NS + 'field"><label>常驻面板</label>'
      + '<button class="' + NS + 'btn' + (c.showMood ? ' pri' : '') + '" data-act="cfg-panel">' + (c.showMood ? '显示' : '隐藏') + '</button></div>'
      + '</section>')

    out.push('<section class="' + NS + 'card"><h4>数据</h4>'
      + '<div class="' + NS + 'field"><label>每日日志</label><span class="' + NS + 'chip">' + S.entries.length + ' / ' + ENTRIES_MAX + ' 天</span></div>'
      + '<div class="' + NS + 'field"><label>复盘</label><span class="' + NS + 'chip">' + S.reviews.length + ' / ' + REVIEWS_MAX + ' 条</span></div>'
      + '<div class="' + NS + 'field"><label>状态快照</label><span class="' + NS + 'chip">' + S.snaps.length + ' / ' + SNAPS_MAX + ' 条</span></div>'
      + '<p class="' + NS + 'sub" style="margin:8px 0 0;line-height:1.8">'
      + '日志 / 复盘 / 快照都存在本机插件数据（ctx.data），<b>不进 Store 主集合</b>。'
      + '换设备不会自动带过去 —— 要迁移就用「导出 JSON 全量」再在新设备粘回来合并。</p>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="export-json">导出 JSON 全量</button>'
      + '<button class="' + NS + 'btn" data-act="export-md-week">导出最近 7 天 Markdown</button>'
      + '<button class="' + NS + 'btn danger" data-act="clear-all">清空日志与复盘</button>'
      + '</div></section>')

    out.push('<section class="' + NS + 'card"><h4>从备份恢复（JSON）</h4>'
      + '<p class="' + NS + 'sub" style="margin:0 0 8px">把「导出 JSON 全量」得到的文件内容粘到下面。'
      + '按日期 / id 合并：同一天覆盖、新的一天追加 —— 这是唯一的回环通道。</p>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="imp-json" style="min-height:88px" placeholder=\'{"schema":3,"entries":[...],"reviews":[...]}\'>'
      + esc(S.impJson || '') + '</textarea>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="imp-json-do">解析并合并</button>'
      + '<span class="' + NS + 'sub" style="align-self:center">只认 entries / reviews / snaps，多余字段忽略</span>'
      + '</div>'
      + (S.impMsg ? '<div class="' + NS + 'note ' + (S.impOk ? 'good' : 'warn') + '"><div>' + esc(S.impMsg) + '</div></div>' : '')
      + '</section>')

    out.push('<section class="' + NS + 'card"><h4>口径</h4>'
      + '<table class="' + NS + 'table"><thead><tr><th>显示</th><th>来自</th><th>注意</th></tr></thead><tbody>'
      + [
        ['距考研 / 今日任务 / 连续打卡', 'Store（settings.examDate / todayTaskStats / studyStreak）', '现读现算，插件不复制；没配日期时是 0，不代表今天考'],
        ['心情 / 精力', '日志条目（ctx.data）', '没记录就是 null，界面写"未记录"，不拿邻近值顶'],
        ['站内心情', '保存**今天**日志时同步写 Store.mental', '历史日期不回写，过去不该被之后的补记改写'],
        ['复盘统计', '区间内真实存在的日志与快照', '缺的天不插值；样本为 0 时显示 —'],
        ['趋势 / 节律', '本机快照，最多 ' + SNAPS_MAX + ' 条', '少于 4 天只提示"样本不足"'],
      ].map(function (r) {
        return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td><td>' + esc(r[2]) + '</td></tr>'
      }).join('') + '</tbody></table></section>')
    return out.join('')
  }

  /* ══════════════ 19. 导出 / 导入 ══════════════ */

  function jsonPayload(ctx) {
    return {
      schema: SCHEMA,
      app: PID,
      exportedAt: new Date().toISOString(),
      entries: entriesGet(ctx),
      reviews: reviewsGet(ctx),
      snaps: snapsGet(ctx)
    }
  }

  function exportJSON(ctx) {
    try {
      var payload = jsonPayload(ctx)
      var name = '每日日志_备份_' + dkey() + '_' + pad2(new Date().getHours()) + pad2(new Date().getMinutes()) + '.json'
      ctx.api.download(name, JSON.stringify(payload, null, 2), 'application/json')
      toast(ctx, '已导出 ' + payload.entries.length + ' 天日志 / ' + payload.reviews.length + ' 条复盘', 'success')
    } catch (e) {
      toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger')
    }
  }

  function importJSON(ctx, raw) {
    var txt = String(raw || '').trim()
    if (!txt) return { ok: false, msg: '还是空的 —— 把 JSON 内容粘进来。' }
    var obj = null
    try { obj = JSON.parse(txt) } catch (e) {
      return { ok: false, msg: 'JSON 解析失败：' + String((e && e.message) || e).slice(0, 80) }
    }
    if (!obj || typeof obj !== 'object') return { ok: false, msg: '结构不对：应是一个对象，含 entries / reviews。' }

    var ents = Array.isArray(obj) ? obj : (Array.isArray(obj.entries) ? obj.entries : [])
    var revs = (obj && Array.isArray(obj.reviews)) ? obj.reviews : []
    var snps = (obj && Array.isArray(obj.snaps)) ? obj.snaps : []
    if (!ents.length && !revs.length && !snps.length) {
      return { ok: false, msg: '没找到可合并的数据：需要 entries / reviews / snaps 至少一个数组。' }
    }

    var eAdded = 0, eUpdated = 0, eSkip = 0
    var list = entriesGet(ctx)
    ents.forEach(function (x) {
      var e = normEntry(x)
      if (!e) { eSkip++; return }
      var had = !!entryOfDay(list, e.day)
      list = upsertEntry(list, e)
      if (had) eUpdated++; else eAdded++
    })
    entriesSave(ctx, list)

    var rAdded = 0, rUpdated = 0, rSkip = 0
    var rlist = reviewsGet(ctx)
    revs.forEach(function (x) {
      var r = normReview(x)
      if (!r) { rSkip++; return }
      var had = !!findReview(rlist, r.id)
      rlist = upsertReview(rlist, r)
      if (had) rUpdated++; else rAdded++
    })
    reviewsSave(ctx, rlist)

    var sAdded = 0
    if (snps.length) {
      var slist = snapsGet(ctx)
      var byDay = {}
      slist.forEach(function (s) { byDay[s.day] = s })
      snps.forEach(function (x) {
        var s = normSnap(x)
        if (!s) return
        if (!byDay[s.day]) sAdded++
        byDay[s.day] = s
      })
      var merged = Object.keys(byDay).sort().map(function (k) { return byDay[k] })
      snapsSave(ctx, merged)
    }

    return {
      ok: true,
      msg: '合并完成：日志新增 ' + eAdded + ' 天、覆盖 ' + eUpdated + ' 天'
        + (eSkip ? '、跳过 ' + eSkip + ' 条无效' : '')
        + '；复盘新增 ' + rAdded + '、覆盖 ' + rUpdated + (rSkip ? '、跳过 ' + rSkip : '')
        + (snps.length ? '；快照补 ' + sAdded + ' 天' : '') + '。'
    }
  }

  function entriesTableMD(ents) {
    var lines = ['| 日期 | 心情 | 精力 | 标签 | 正文 |', '|---|---|---|---|---|']
    ents.forEach(function (e) {
      lines.push('| ' + e.day + ' | ' + (e.mood == null ? '—' : e.mood) + ' | ' + (e.energy == null ? '—' : e.energy)
        + ' | ' + (e.tags.join('/') || '—') + ' | ' + String(e.body || '').replace(/\r?\n/g, ' ').replace(/\|/g, '/').slice(0, 160) + ' |')
    })
    return lines
  }

  function reviewMD(ctx, r) {
    var st = reviewStats(ctx, r.startDay, r.endDay)
    var wins = Array.isArray(r.wins) ? r.wins : []
    var blockers = Array.isArray(r.blockers) ? r.blockers : []
    var lines = []
    lines.push('# ' + (r.kind === 'month' ? '月度复盘' : '周复盘') + '：' + r.startDay + ' ~ ' + r.endDay)
    lines.push('')
    lines.push('> 生成：' + timeText(Date.now()))
    lines.push('')
    lines.push('## 区间统计')
    lines.push('')
    lines.push('- 出勤（写了日报）：' + st.wrote + ' / ' + st.days + ' 天')
    lines.push('- 心情均值：' + fmt1(st.moodAvg) + '（' + st.moodN + ' 天有分数）')
    lines.push('- 精力均值：' + fmt1(st.energyAvg) + '（' + st.energyN + ' 天有分数）')
    lines.push('- 任务完成：' + st.done + (st.total ? ' / ' + st.total : '') + '（' + st.snapDays + ' 天快照）')
    lines.push('')
    lines.push('## 做成了什么')
    lines.push('')
    if (wins.length) wins.forEach(function (x) { lines.push('- ' + x) })
    else lines.push('- （没写）')
    lines.push('')
    lines.push('## 卡在哪')
    lines.push('')
    if (blockers.length) blockers.forEach(function (x) { lines.push('- ' + x) })
    else lines.push('- （没写）')
    lines.push('')
    lines.push('## 下一步押什么')
    lines.push('')
    lines.push(r.nextFocus || '（没写）')
    lines.push('')
    lines.push('## 逐日日志')
    lines.push('')
    if (st.entries.length) entriesTableMD(st.entries).forEach(function (l) { lines.push(l) })
    else lines.push('（这个区间没有写日志）')
    return lines.join(NL())
  }

  function exportReviewMD(ctx, r) {
    try {
      var name = '每日日志_' + (r.kind === 'month' ? '月复盘' : '周复盘') + '_' + r.startDay.replace(/-/g, '') + '-' + r.endDay.replace(/-/g, '') + '.md'
      ctx.api.download(name, reviewMD(ctx, r), 'text/markdown;charset=utf-8')
      toast(ctx, '已导出复盘 Markdown', 'success')
    } catch (e) {
      toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger')
    }
  }

  function exportWeekMD(ctx) {
    var end = todayKey(ctx)
    var start = shiftDay(end, -6)
    var r = { kind: 'week', startDay: start, endDay: end }
    try {
      var name = '每日日志_最近7天_' + start.replace(/-/g, '') + '-' + end.replace(/-/g, '') + '.md'
      ctx.api.download(name, reviewMD(ctx, r), 'text/markdown;charset=utf-8')
      toast(ctx, '已导出最近 7 天 Markdown', 'success')
    } catch (e) {
      toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger')
    }
  }

  /* ══════════════ 20. 视图表 / 状态 / 迁移 ══════════════ */

  var VIEWS = [
    { k: 'today', t: '今日', f: viewToday },
    { k: 'write', t: '写日报', f: viewWrite },
    { k: 'timeline', t: '时间线', f: viewTimeline },
    { k: 'review', t: '复盘', f: viewReview },
    { k: 'snaps', t: '快照', f: viewSnaps },
    { k: 'rhythm', t: '节律', f: viewRhythm },
    { k: 'journey', t: '里程', f: viewJourney },
    { k: 'coach', t: 'AI 教练', f: viewCoach },
    { k: 'config', t: '设置', f: viewConfig }
  ]

  function migrate(ctx) {
    var v = num(dataGet(ctx, K_SCHEMA, 0))
    if (v >= SCHEMA) return
    /* v2 → v3：v2 只有 dbHistory（每日快照）。搬进 dbSnaps 后不再写旧键，
     * 但旧键保留不动 —— 万一用户回退版本，数据还在。
     *
     * 【按天合并，而不是"新库为空才搬"】
     * init 里会先 snapRecord 写一条今天的快照；如果这里还要求 dbSnaps 为空，
     * 那条今天的快照就会把整段 v2 历史挡在门外（静默丢数据）。
     * 所以按天并集：已存在的天以新快照为准，缺的天从旧键补。 */
    var old = dataGet(ctx, K_HISTORY, null)
    if (Array.isArray(old) && old.length) {
      var byDay = {}
      snapsGet(ctx).forEach(function (s) { byDay[s.day] = s })
      old.forEach(function (x) {
        var s = normSnap(x)
        if (s && !byDay[s.day]) byDay[s.day] = s
      })
      var merged = Object.keys(byDay).sort().map(function (k) { return byDay[k] })
      if (merged.length) snapsSave(ctx, merged)
    }
    entriesSave(ctx, entriesGet(ctx))
    reviewsSave(ctx, reviewsGet(ctx))
    dataSet(ctx, K_SCHEMA, SCHEMA)
  }

  function stateOf(ctx) {
    var d = stats(ctx)
    var ents = entriesGet(ctx)
    var snaps = snapsGet(ctx)
    var v = keepGet(ctx, K_VIEW, 'today')
    var today = todayKey(ctx)
    var draft = draftGet(ctx, today) || draftFromEntry(entryOfDay(ents, today), today)
    var S = {
      d: d,
      entries: ents,
      reviews: reviewsGet(ctx),
      snaps: snaps,
      insights: insightsOf(d, snaps, cfgGet(ctx)),
      cfg: cfgGet(ctx),
      view: VIEWS.some(function (x) { return x.k === v }) ? v : 'today',
      draft: draft,
      tlQ: '', tlFilter: 'all', tlPage: 0, tlSel: {},
      rDraft: null,
      coach: coachGet(ctx), coachBusy: false, coachErr: '',
      impJson: '', impMsg: '', impOk: false
    }
    return S
  }

  function refresh(ctx, S) {
    S.d = stats(ctx)
    S.entries = entriesGet(ctx)
    S.reviews = reviewsGet(ctx)
    S.snaps = snapsGet(ctx)
    S.cfg = cfgGet(ctx)
    S.insights = insightsOf(S.d, S.snaps, S.cfg)
    /* 选择集随删除收敛，避免"选了 5 天、删了 2 天还显示 5" */
    var alive = {}
    S.entries.forEach(function (e) { alive[e.day] = 1 })
    Object.keys(S.tlSel).forEach(function (day) { if (!alive[day]) delete S.tlSel[day] })
    return S
  }

  function goto(root, ctx, S, view) {
    if (!VIEWS.some(function (x) { return x.k === view })) return
    S.view = view
    keepSet(ctx, K_VIEW, view)
    render(root, ctx, S)
  }

  function openWrite(ctx, S, root, day) {
    if (!isDay(day)) day = todayKey(ctx)
    S.draft = draftGet(ctx, day) || draftFromEntry(entryOfDay(S.entries, day), day)
    goto(root, ctx, S, 'write')
  }

  /* ══════════════ 21. 动作 ══════════════ */

  function draftSyncUI(root, S) {
    var d = S.draft
    patchHTML(root, '[data-reg="mood-scale"]', scaleHTML('w-mood', d.mood, true))
    patchHTML(root, '[data-reg="energy-scale"]', scaleHTML('w-energy', d.energy, true))
    patchText(root, '[data-reg="mood-hint"]', d.mood == null ? '未记录' : d.mood + ' 分 · ' + moodLevel(d.mood))
    patchText(root, '[data-reg="energy-hint"]', d.energy == null ? '未记录' : d.energy + ' 分 · ' + moodLevel(d.energy))
  }

  function saveEntry(ctx, S, root, backToTimeline) {
    var d = S.draft
    if (!d) return
    if (draftEmpty(d)) { toast(ctx, '这一天还什么都没写 —— 至少记一个心情分数或写一句话', 'warn'); return }
    var old = entryOfDay(S.entries, d.day)
    var e = putEntry(ctx, {
      id: old ? old.id : '',
      day: d.day,
      mood: d.mood,
      energy: d.energy,
      tags: d.tags,
      body: d.body,
      tomorrow: (d.tomorrow || []).filter(function (t) { return flat(t) }),
      createdAt: old ? old.createdAt : nowTs(),
      updatedAt: nowTs()
    })
    if (!e) { toast(ctx, '保存失败：日期不合法', 'danger'); return }
    draftDrop(ctx, d.day)
    syncStoreMood(ctx, d.day, e.mood)
    S.draft = draftFromEntry(e, e.day)
    if (e.day === todayKey(ctx)) snapRecord(ctx, true)
    refresh(ctx, S)
    toast(ctx, '已保存 ' + dayLabel(e.day) + ' 的日报', 'success')
    if (backToTimeline) goto(root, ctx, S, 'timeline')
    else render(root, ctx, S)
  }

  function quickMood(ctx, S, root, n) {
    var day = todayKey(ctx)
    var old = entryOfDay(S.entries, day)
    if (old && old.mood === n) {
      /* 再点一次同一个分数 = 取消（回到未记录） */
      putEntry(ctx, {
        id: old.id, day: day, mood: null, energy: old.energy, tags: old.tags,
        body: old.body, tomorrow: old.tomorrow, createdAt: old.createdAt, updatedAt: nowTs()
      })
      toast(ctx, '已清空今天的心情分数', 'info')
    } else {
      putEntry(ctx, {
        id: old ? old.id : '', day: day, mood: n, energy: old ? old.energy : null,
        tags: old ? old.tags : [], body: old ? old.body : '', tomorrow: old ? old.tomorrow : [],
        createdAt: old ? old.createdAt : nowTs(), updatedAt: nowTs()
      })
      syncStoreMood(ctx, day, n)
      toast(ctx, '心情已记录：' + n + '/10', 'success')
    }
    snapRecord(ctx, true)
    refresh(ctx, S)
    render(root, ctx, S)
  }

  function delEntryDays(ctx, S, root, days, label) {
    var gone = delEntries(ctx, days)
    if (!gone.length) { toast(ctx, '没有可删除的日志', 'warn'); return 0 }
    undoSet(ctx, 'entries', gone, label || ('删除 ' + gone.length + ' 天日志'))
    days.forEach(function (day) { draftDrop(ctx, day) })
    if (S.draft && days.indexOf(S.draft.day) >= 0) {
      S.draft = draftFromEntry(null, S.draft.day)
    }
    refresh(ctx, S)
    toast(ctx, '已删除 ' + gone.length + ' 天，可撤销', 'info')
    render(root, ctx, S)
    return gone.length
  }

  function saveReview(ctx, S, root) {
    var d = S.rDraft
    if (!d) return
    if (!isDay(d.startDay) || !isDay(d.endDay)) { toast(ctx, '日期不合法：起止都要是 YYYY-MM-DD', 'warn'); return }
    if (!d.wins.length && !d.blockers.length && !flat(d.nextFocus)) {
      toast(ctx, '复盘还空着：至少写一条 wins、卡点或下一步重点', 'warn'); return
    }
    var old = d.id ? findReview(S.reviews, d.id) : null
    var r = normReview({
      id: d.id || '',
      kind: d.kind,
      startDay: d.startDay,
      endDay: d.endDay,
      wins: d.wins,
      blockers: d.blockers,
      nextFocus: d.nextFocus,
      createdAt: old ? old.createdAt : nowTs(),
      updatedAt: nowTs()
    })
    if (!r) { toast(ctx, '保存失败：日期不合法', 'danger'); return }
    reviewsSave(ctx, upsertReview(S.reviews, r))
    S.rDraft = null
    refresh(ctx, S)
    toast(ctx, '复盘已保存', 'success')
    render(root, ctx, S)
  }

  /* ══════════════ 22. 事件 ══════════════ */

  /** 取行内 id：行内按钮放 data-id，通用动作放 data-v，两者都要认。
   * 只读 data-v 的写法曾让「编辑 / 删除」整排静默失效（点了没反应，控制台干净）。 */
  function idOf(el, value) {
    var id = el && el.getAttribute && el.getAttribute('data-id')
    return id || value || ''
  }

  function doAct(ctx, S, root, act, value, el) {
    if (act === 'tab') { goto(root, ctx, S, value); return }
    if (act === 'ai-coach') { askCoach(ctx, root, S); return }
    if (act === 'go') {
      try { if (ctx.api && typeof ctx.api.go === 'function') ctx.api.go(value); else if (ctx.api && typeof ctx.api.goTool === 'function') ctx.api.goTool(value) } catch (e) { }
      return
    }

    /* ── 今日：快记心情 ── */
    if (act === 'q-mood') { quickMood(ctx, S, root, clamp(value, 0, 10, 5)); return }

    /* ── 打开某一天的编辑器 ── */
    if (act === 'g-open') { openWrite(ctx, S, root, idOf(el, value)); return }

    /* ── 日报编辑器 ── */
    if (act === 'w-prev' || act === 'w-next') {
      S.draft.day = shiftDay(S.draft.day, act === 'w-prev' ? -1 : 1)
      openWrite(ctx, S, root, S.draft.day)
      return
    }
    if (act === 'w-today') { openWrite(ctx, S, root, todayKey(ctx)); return }
    if (act === 'w-mood') {
      var mv = clamp(value, 0, 10, 5)
      S.draft.mood = (S.draft.mood === mv ? null : mv)
      draftPut(ctx, S.draft)
      draftSyncUI(root, S)
      return
    }
    if (act === 'w-energy') {
      var ev = clamp(value, 0, 10, 5)
      S.draft.energy = (S.draft.energy === ev ? null : ev)
      draftPut(ctx, S.draft)
      draftSyncUI(root, S)
      return
    }
    if (act === 'w-clear-mood') {
      S.draft.mood = null
      draftPut(ctx, S.draft)
      draftSyncUI(root, S)
      return
    }
    if (act === 'w-clear-energy') {
      S.draft.energy = null
      draftPut(ctx, S.draft)
      draftSyncUI(root, S)
      return
    }
    if (act === 'w-save') { saveEntry(ctx, S, root, false); return }
    if (act === 'w-save-back') { saveEntry(ctx, S, root, true); return }
    if (act === 'w-del') {
      var day = S.draft.day
      var target = entryOfDay(S.entries, day)
      if (!target) { toast(ctx, '这一天还没有日志', 'warn'); return }
      if (!confirmDo(ctx, '删除 ' + day + ' 的日志？' + NL() + NL() + '删完可以在顶部撤销（只保留最近一次）。')) return
      undoSet(ctx, 'entries', [target], '删除 1 天日志')
      delEntries(ctx, [day])
      draftDrop(ctx, day)
      S.draft = draftFromEntry(null, day)
      refresh(ctx, S)
      toast(ctx, '已删除，可撤销', 'info')
      goto(root, ctx, S, 'timeline')
      return
    }

    /* ── 时间线 ── */
    if (act === 'tl-open') { openWrite(ctx, S, root, idOf(el, value)); return }
    if (act === 'tl-sel') {
      var sd = el && el.getAttribute('data-id')
      if (!sd) return
      if (S.tlSel[sd]) delete S.tlSel[sd]
      else S.tlSel[sd] = 1
      render(root, ctx, S)
      return
    }
    if (act === 'tl-sel-all') {
      S.tlSel = {}
      tlFiltered(S).forEach(function (e) { S.tlSel[e.day] = 1 })
      render(root, ctx, S)
      return
    }
    if (act === 'tl-sel-clear') { S.tlSel = {}; render(root, ctx, S); return }
    if (act === 'tl-del') {
      var dd = idOf(el, value)
      var one = entryOfDay(S.entries, dd)
      if (!one) return
      if (!confirmDo(ctx, '删除 ' + dd + ' 的日志？' + NL() + NL() + trunc(one.body || '（只记了分数）', 60) + NL() + NL() + '删完可以在顶部撤销。')) return
      undoSet(ctx, 'entries', [one], '删除 1 天日志')
      delEntries(ctx, [dd])
      draftDrop(ctx, dd)
      refresh(ctx, S)
      toast(ctx, '已删除，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'tl-batch-del') {
      var days = Object.keys(S.tlSel)
      if (!days.length) return
      if (!confirmDo(ctx, '删除选中的 ' + days.length + ' 天日志？' + NL() + NL() + '删完可以在顶部撤销（只保留最近一次）。')) return
      delEntryDays(ctx, S, root, days, '批量删除 ' + days.length + ' 天')
      S.tlSel = {}
      render(root, ctx, S)
      return
    }
    if (act === 'tl-page') {
      S.tlPage = Math.max(0, S.tlPage + num(value, 0))
      render(root, ctx, S)
      return
    }

    /* ── 复盘 ── */
    if (act === 'rv-new') {
      var kind = value === 'month' ? 'month' : 'week'
      var today = todayKey(ctx)
      var range = kind === 'month' ? monthRange(today) : weekRange(today)
      S.rDraft = { id: '', kind: kind, startDay: range.start, endDay: range.end, wins: [], blockers: [], nextFocus: '' }
      render(root, ctx, S)
      return
    }
    if (act === 'rv-cancel') { S.rDraft = null; render(root, ctx, S); return }
    if (act === 'rv-kind') {
      if (!S.rDraft) return
      S.rDraft.kind = value === 'month' ? 'month' : 'week'
      var rg = S.rDraft.kind === 'month' ? monthRange(S.rDraft.startDay) : weekRange(S.rDraft.startDay)
      S.rDraft.startDay = rg.start
      S.rDraft.endDay = rg.end
      render(root, ctx, S)
      return
    }
    if (act === 'rv-edit') {
      var r0 = findReview(S.reviews, idOf(el, value))
      if (!r0) return
      S.rDraft = {
        id: r0.id, kind: r0.kind, startDay: r0.startDay, endDay: r0.endDay,
        wins: r0.wins.slice(), blockers: r0.blockers.slice(), nextFocus: r0.nextFocus
      }
      render(root, ctx, S)
      return
    }
    if (act === 'rv-save') { saveReview(ctx, S, root); return }
    if (act === 'rv-md') {
      var r1 = findReview(S.reviews, idOf(el, value))
      if (r1) exportReviewMD(ctx, r1)
      return
    }
    if (act === 'rv-del') {
      var rid = idOf(el, value)
      var r2 = findReview(S.reviews, rid)
      if (!r2) return
      if (!confirmDo(ctx, '删除这条复盘？' + NL() + NL() + reviewLabel(r2) + NL() + NL() + '删完可以在顶部撤销。')) return
      undoSet(ctx, 'reviews', [r2], '删除复盘')
      reviewsSave(ctx, S.reviews.filter(function (x) { return x.id !== rid }))
      if (S.rDraft && S.rDraft.id === rid) S.rDraft = null
      refresh(ctx, S)
      toast(ctx, '已删除，可撤销', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 撤销 ── */
    if (act === 'undo') {
      var u = undoGet(ctx)
      if (!u) { toast(ctx, '没有可撤销的操作', 'warn'); return }
      var n = restoreUndo(ctx)
      refresh(ctx, S)
      toast(ctx, '已恢复 ' + n + ' 条', 'success')
      render(root, ctx, S)
      return
    }

    /* ── 快照 / 导出 ── */
    if (act === 'record-force') {
      snapRecord(ctx, true)
      refresh(ctx, S)
      toast(ctx, '已记录今天的快照', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'export-json') { exportJSON(ctx); return }
    if (act === 'export-md-week') { exportWeekMD(ctx); return }
    if (act === 'imp-json-do') {
      var ta = q1(root, '[data-act="imp-json"]')
      var res = importJSON(ctx, ta ? ta.value : S.impJson)
      S.impMsg = res.msg
      S.impOk = !!res.ok
      if (res.ok) S.impJson = ''
      refresh(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'clear-all') {
      if (!S.entries.length && !S.reviews.length) { toast(ctx, '本来就是空的', 'warn'); return }
      if (!confirmDo(ctx, '清空全部 ' + S.entries.length + ' 天日志和 ' + S.reviews.length + ' 条复盘？'
        + NL() + NL() + '这个操作不能撤销 —— 建议先「导出 JSON 全量」备份。')) return
      entriesSave(ctx, [])
      reviewsSave(ctx, [])
      undoClear(ctx)
      S.draft = draftFromEntry(null, todayKey(ctx))
      S.rDraft = null
      S.tlSel = {}
      refresh(ctx, S)
      toast(ctx, '日志与复盘已清空（快照保留）', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 设置 ── */
    if (act === 'cfg-panel') {
      var c = cfgGet(ctx)
      cfgSet(ctx, { showMood: !c.showMood })
      S.cfg = cfgGet(ctx)
      render(root, ctx, S)
      return
    }
  }

  /** 输入类：过程中不整页重绘（会丢焦点 / 光标），只更新状态与字数 */
  function onInput(ctx, S, root, el) {
    var act = el.getAttribute && el.getAttribute('data-act')
    if (!act) return

    if (act === 'tl-q') {
      S.tlQ = el.value
      S.tlPage = 0
      patchHTML(root, '[data-reg="tl-list"]', timelineList(ctx, S))
      patchText(root, '[data-reg="tl-count"]', tlFiltered(S).length + ' 条匹配')
      return
    }

    if (act === 'w-body') {
      S.draft.body = el.value
      draftPut(ctx, S.draft)
      patchText(root, '[data-reg="w-body-n"]', String(el.value.length) + ' / ' + BODY_MAX)
      return
    }
    if (act === 'w-tags') {
      S.draft.tags = String(el.value).split(/[\s,，]+/).filter(Boolean).slice(0, TAGS_MAX)
      draftPut(ctx, S.draft)
      return
    }
    if (act === 'w-tom') {
      var i = num(el.getAttribute('data-i'), 0)
      if (!Array.isArray(S.draft.tomorrow)) S.draft.tomorrow = []
      S.draft.tomorrow[i] = el.value
      draftPut(ctx, S.draft)
      return
    }

    if (act === 'rv-wins') {
      if (S.rDraft) S.rDraft.wins = linesOf(el.value, 12)
      return
    }
    if (act === 'rv-blockers') {
      if (S.rDraft) S.rDraft.blockers = linesOf(el.value, 12)
      return
    }
    if (act === 'rv-focus') {
      if (S.rDraft) S.rDraft.nextFocus = el.value
      return
    }

    if (act === 'imp-json') { S.impJson = el.value; return }
  }

  function onChange(ctx, S, root, el) {
    var act = el.getAttribute && el.getAttribute('data-act')
    if (!act) return
    if (act === 'w-day') {
      if (!isDay(el.value)) return
      openWrite(ctx, S, root, el.value)
      return
    }
    if (act === 'tl-filter') {
      S.tlFilter = el.value
      S.tlPage = 0
      render(root, ctx, S)
      return
    }
    if (act === 'rv-start' && S.rDraft) {
      if (isDay(el.value)) {
        S.rDraft.startDay = el.value
        if (S.rDraft.startDay > S.rDraft.endDay) S.rDraft.endDay = S.rDraft.startDay
        patchHTML(root, '[data-reg="rv-stats"]', statsHTML(ctx, S.rDraft))
      }
      return
    }
    if (act === 'rv-end' && S.rDraft) {
      if (isDay(el.value)) {
        S.rDraft.endDay = el.value
        if (S.rDraft.endDay < S.rDraft.startDay) S.rDraft.startDay = S.rDraft.endDay
        patchHTML(root, '[data-reg="rv-stats"]', statsHTML(ctx, S.rDraft))
      }
      return
    }
    if (act === 'custom-motto') {
      dataSet(ctx, K_MOTTO, flat(el.value).slice(0, 120))
      S.d = stats(ctx)
      toast(ctx, '每日一句已更新', 'success')
      return
    }
    if (act === 'cfg-mood') { cfgSet(ctx, { moodGoal: clamp(el.value, 0, 10, 7) }); S.cfg = cfgGet(ctx); return }
    if (act === 'cfg-task') { cfgSet(ctx, { taskGoal: clamp(el.value, 0, 50, 5) }); S.cfg = cfgGet(ctx); return }
  }

  /* ══════════════ 23. Shell ══════════════ */

  function rerenderBody(ctx, S, root) {
    var page = q1(root, '[data-region="body"]')
    if (!page) { render(root, ctx, S); return }
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0]
    if (!cur) return
    try { page.innerHTML = cur.f(ctx, S) } catch (e) { render(root, ctx, S) }
  }

  function bindRegion(root, ctx, S) {
    /* 委托必须挂在**包含 tab 的 root** 上：tab 行在 body 区域外，
     * 挂 body 会让整排 tab 像死的一样。root 整体重绘时监听会丢，
     * 所以用 __dbBound 幂等标记只绑一次。 */
    if (!root || root.__dbBound) return
    root.__dbBound = true
    root.addEventListener('click', function (ev) {
      var t = ev.target
      for (var i = 0; i < 6 && t && t !== root; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        doAct(ctx, S, root, a, t.getAttribute('data-v'), t)
        return
      }
    })
    root.addEventListener('input', function (ev) { onInput(ctx, S, root, ev.target) })
    root.addEventListener('change', function (ev) { onChange(ctx, S, root, ev.target) })
  }

  function render(root, ctx, S) {
    if (!root) return
    var u = undoGet(ctx)
    var header = '<div class="' + NS + 'tabs" role="tablist">'
      + VIEWS.map(function (v) {
        return '<button class="' + NS + 'tab' + (S.view === v.k ? ' on' : '') + '" data-act="tab" data-v="' + v.k + '" role="tab"'
          + ' aria-selected="' + (S.view === v.k ? 'true' : 'false') + '">' + esc(v.t) + '</button>'
      }).join('') + '</div>'
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0] || VIEWS[0]
    var body = ''
    try { body = cur.f(ctx, S) } catch (e) {
      body = '<div class="' + NS + 'note warn"><div><b>这个视图渲染失败了</b>'
        + esc((e && e.message) || e) + ' —— 切到「今日」还能继续用。</div></div>'
    }
    var undoBar = u
      ? '<div class="' + NS + 'note info" style="margin:0"><div><b>刚' + esc(u.label) + '（' + u.items.length + ' 条）</b>'
        + '<span style="margin-left:8px"><button class="' + NS + 'btn sm pri" data-act="undo">撤销</button></span></div></div>'
      : ''
    root.innerHTML = '<div class="' + NS + 'page">' + header + undoBar
      + '<div data-region="body">' + body + '</div></div>'
    bindRegion(root, ctx, S)
  }

  function mount(el, ctx) {
    style(ctx)
    migrate(ctx)
    var S = stateOf(ctx)
    snapRecord(ctx, false)
    refresh(ctx, S)
    render(el, ctx, S)
    var onKey = function (ev) {
      if (ev.key === 'Escape' && S.view === 'write') {
        openWrite(ctx, S, el, todayKey(ctx))
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && S.view === 'write') {
        saveEntry(ctx, S, el, false)
      }
    }
    el.addEventListener('keydown', onKey)
    return function () {
      try { el.removeEventListener('keydown', onKey) } catch (e) { }
      el.innerHTML = ''
    }
  }

  /* ══════════════ 24. 面板（契约：id / 订阅刷新 / 导出） ══════════════ */

  function panelRender(ctx, box) {
    style(ctx)
    migrate(ctx)
    if (!cfgGet(ctx).showMood) { box.innerHTML = ''; return }
    var d = stats(ctx)
    var today = todayKey(ctx)
    var ent = entryOfDay(entriesGet(ctx), today)
    var snaps = snapsGet(ctx)
    var spark = sparkline(trendOf(snaps, 7, 'mood').map(function (x) { return x.v }), 10)
    var logLine = !ent
      ? '今日日报：还没写'
      : '今日日报：心情 ' + (ent.mood == null ? '—' : ent.mood) + ' · 精力 ' + (ent.energy == null ? '—' : ent.energy)
    box.innerHTML = '<div class="' + NS + 'panel">'
      + '<div class="' + NS + 'days">' + d.left + '</div>'
      + '<div class="' + NS + 'sub">距考研还有 ' + d.left + ' 天</div>'
      + '<div>今日任务 <b>' + d.done + '/' + d.total + '</b>（' + d.pct + '%）</div>'
      + '<div class="' + NS + 'bar"><i style="width:' + d.pct + '%"></i></div>'
      + '<div class="' + NS + 'sub">' + I('cpChat', '语') + ' ' + esc(moodText(d.mood)) + '</div>'
      + '<div class="' + NS + 'sub">' + esc(logLine) + '</div>'
      + spark
      + '<div class="' + NS + 'quote">' + esc(d.motto) + '</div>'
      + '<div class="btn-row" style="justify-content:center">'
      + '<button class="btn btn-sm btn-primary" data-db-write>写日报</button>'
      + '<button class="btn btn-sm btn-ghost" data-g="dashboard">仪表盘</button>'
      + '<button class="btn btn-sm btn-ghost" data-dl>导出日志</button></div></div>'

    var wr = box.querySelector('[data-db-write]')
    if (wr) wr.onclick = function () {
      try { keepSet(ctx, K_VIEW, 'write'); if (ctx.api && typeof ctx.api.goTool === 'function') ctx.api.goTool('daily-boost-page') } catch (e) { }
    }
    var go = box.querySelector('[data-g=dashboard]')
    if (go) go.onclick = function () { try { ctx.api.go('dashboard') } catch (e) { } }
    var dl = box.querySelector('[data-dl]')
    if (dl) dl.onclick = function () {
      try {
        var payload = jsonPayload(ctx)
        ctx.api.download('每日日志_面板导出_' + today + '.json', JSON.stringify(payload, null, 2), 'application/json')
        if (typeof ctx.log === 'function') ctx.log('已从面板导出每日日志')
      } catch (e) { }
    }
  }

  /* ══════════════ 25. 注册 ══════════════ */

  var api = {
    id: PID,
    name: '每日日志',
    version: VERSION,
    author: '内置',
    desc: '每天一条日志（心情 / 精力 / 标签 / 正文 / 明日三件事），可回看任意一天、搜索、编辑、删除撤销；'
      + '按周 / 月自动汇总区间统计写复盘，导出 JSON 全量可粘回合并、导出 Markdown 周报；'
      + '附倒计时、任务、心情趋势、一周节律、状态快照与 AI 状态教练。',
    tools: [{ id: 'daily-boost-page', title: '每日日志', icon: '' + I('rocket', '记') + '', mount: function (el, ctx) { return mount(el, ctx) } }],
    panels: [{ id: 'daily-boost', title: '每日日志', icon: '' + I('rocket', '记') + '', width: 320, height: 470, render: panelRender }],
    config: [
      { key: 'motto', label: '每日一句', type: 'select', default: '轮换', options: ['轮换', '固定第一句', '自定义'] },
      { key: 'moodGoal', label: '心情目标分（0-10）', type: 'number', default: 7 },
      { key: 'taskGoal', label: '每日任务目标', type: 'number', default: 5 },
    ],
    shortcuts: [{ key: 'alt+b', label: '打开每日日志', run: function (ctx) { try { ctx.api.goTool('daily-boost-page') } catch (e) { } } }],
    queries: [
      /* 原 db-today：核心口径原样保留（查询文本不做 HTML 转义，否则实体会被模型读出来） */
      { key: 'db-today', label: '今日进度', run: function (ctx) {
        var d = stats(ctx)
        return '距考研 ' + d.left + ' 天，今日任务完成 ' + d.done + '/' + d.total + '（' + d.pct + '%），连续打卡 '
          + d.streak + ' 天。' + moodText(d.mood) + '。'
      } },
      { key: 'db-mood-trend', label: '心情变化趋势', run: function (ctx) {
        var h = historyGet(ctx)
        if (h.length < 4) return '心情历史只有 ' + h.length + ' 条，还不足以判断趋势。'
        var dm = deltaOf(h, 'mood')
        if (dm == null) return '还没有足够的心情分数记录。'
        return '近 7 天平均心情 ' + (dm > 0 ? '高' : '低') + ' ' + Math.abs(dm)
          + ' 分（对比前 7 天）。当前 ' + moodText(stats(ctx).mood) + '。'
      } },
      { key: 'db-countdown', label: '倒计时与冲刺阶段', run: function (ctx) {
        var d = stats(ctx)
        var m = milestoneOf(d.left)
        return '距初试 ' + d.left + ' 天' + (m ? '，已进入 ' + m.n + ' 天区间' : '') + '。'
          + (d.left <= 14 ? '这个阶段以查漏和保状态为主。' : d.left <= 60 ? '按套卷节奏练、固定时段。' : '还在基础补漏期，别急着追难题。')
      } },
      { key: 'db-rhythm', label: '一周节律', run: function (ctx) {
        var h = historyGet(ctx)
        if (h.length < 7) return '快照只有 ' + h.length + ' 条，样本不够判断星期节律。'
        var days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
        var totals = [0, 0, 0, 0, 0, 0, 0], counts = [0, 0, 0, 0, 0, 0, 0]
        h.forEach(function (x) {
          var d = new Date(x.day + 'T00:00:00')
          if (isNaN(d.getTime())) return
          var w = d.getDay(); counts[w]++; totals[w] += num(x.done)
        })
        var best = -1
        days.forEach(function (_, i) { if (counts[i] && (best < 0 || totals[i] / counts[i] > totals[best] / counts[best])) best = i })
        return best < 0 ? '节律数据不足。' : '过去快照里 ' + days[best] + ' 平均完成任务最多；这只反映实际分布，不是安排建议。'
      } },
      { key: 'db-source', label: '动力面板数字的来源', run: function (ctx) {
        return '倒计时取 settings.examDate，经 ctx.U.daysTo 计算；今日任务取 Store.todayTaskStats()；'
          + '心情取 Store.mental 里当天那条（保存今天日报时同步写入）；连续打卡取 Store.studyStreak()。'
          + '日志、复盘与快照存在插件本机 ctx.data；历史日期的日志不回写 Store。'
      } },
      { key: 'db-motto', label: '当前的每日一句', run: function (ctx) {
        return '用户设置的每日一句：' + mottoOf(ctx) + '。（可在插件中心配置 motto：轮换 / 固定第一句 / 自定义。）'
      } },
      { key: 'db-task-trend', label: '每日完成任务变化', run: function (ctx) {
        var h = historyGet(ctx)
        var dd = deltaOf(h, 'done')
        if (dd == null) return '任务完成历史不足，无法判断变化。'
        return '近 7 天平均每天完成 ' + (dd >= 0 ? '多' : '少') + ' ' + Math.abs(dd)
          + ' 项（对比前 7 天）。今日 ' + stats(ctx).done + '/' + stats(ctx).total + '。'
      } },
      /* 新增：日志与复盘的可查口径 */
      { key: 'db-log-today', label: '今天写了什么', run: function (ctx) {
        var e = entryOfDay(entriesGet(ctx), todayKey(ctx))
        if (!e) return '今天还没有写日报。只要记一个心情分数或一句话也算一条。'
        var bits = []
        bits.push('心情 ' + (e.mood == null ? '未记录' : e.mood + '/10'))
        bits.push('精力 ' + (e.energy == null ? '未记录' : e.energy + '/10'))
        if (e.tags.length) bits.push('标签 ' + e.tags.join('、'))
        bits.push(flat(e.body) ? '正文：' + trunc(e.body, 160) : '正文没写')
        if (e.tomorrow.length) bits.push('明日三件事：' + e.tomorrow.join('；'))
        return '今天（' + e.day + '）的日报：' + bits.join('；') + '。'
      } },
      { key: 'db-log-stats', label: '日志与复盘统计', run: function (ctx) {
        var ents = entriesGet(ctx)
        var revs = reviewsGet(ctx)
        if (!ents.length && !revs.length) return '日志还是空的：还没有写过任何一天的日报，也没有复盘。'
        var moods = ents.filter(function (e) { return e.mood != null }).map(function (e) { return e.mood })
        var energies = ents.filter(function (e) { return e.energy != null }).map(function (e) { return e.energy })
        return '已写 ' + ents.length + ' 天日志（心情有分 ' + moods.length + ' 天，均值 '
          + (avgOf(moods) == null ? '—' : fmt1(avgOf(moods))) + '；精力均值 '
          + (avgOf(energies) == null ? '—' : fmt1(avgOf(energies))) + '），复盘 ' + revs.length + ' 条。'
      } },
    ],
    memory: '用户装有「每日日志」插件（原今日动力面板）：每天一条日志（心情 / 精力 / 标签 / 正文 / 明日三件事），'
      + '可回看与检索任意一天；按周 / 月自动汇总写复盘；另有倒计时、任务、心情趋势、节律、快照与 AI 状态教练。'
      + '用户问「今天进度」（db-today）、「今天写了什么」（db-log-today）、「写了多少天」（db-log-stats）、'
      + '「心情最近怎么样」（db-mood-trend）、「还有多少天」（db-countdown）时可查。'
      + '数字来自 Store 与本机日志；数据不足时如实说不足，心情未记录就说未记录。',
    init: function (ctx) {
      try {
        var panelDef = ctx.PluginBus.panels().filter(function (p) { return p.pid === ctx.pid })[0]
        ctx.unsub = ctx.PluginBus.subscribe(ctx.pid, function () {
          var p = document.getElementById('plg-panel-daily-boost')
          if (p && panelDef) {
            var box = p.querySelector('.plg-panel-b')
            if (box) { try { panelDef.render(ctx, box) } catch (e) { } }
          }
        })
        if (typeof ctx.log === 'function') ctx.log('每日日志已就绪（数据变化自动刷新）')
        snapRecord(ctx, false)
      } catch (e) { }
    },
    onDisable: function (ctx) { try { if (ctx.unsub) ctx.unsub(); if (typeof ctx.log === 'function') ctx.log('每日日志已停止') } catch (e) { } },
  }

  if (typeof window !== 'undefined' && window.__DB_DEBUG__) {
    window.__dbInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, shiftDay: shiftDay,
      isDay: isDay, weekRange: weekRange, monthRange: monthRange, dayLabel: dayLabel,
      stats: stats, moodText: moodText, moodLevel: moodLevel,
      normEntry: normEntry, entriesGet: entriesGet, entriesSave: entriesSave, entryOfDay: entryOfDay,
      upsertEntry: upsertEntry, putEntry: putEntry, delEntries: delEntries, entriesIn: entriesIn,
      searchEntries: searchEntries, draftFromEntry: draftFromEntry, draftGet: draftGet,
      normReview: normReview, reviewsGet: reviewsGet, reviewsSave: reviewsSave, upsertReview: upsertReview,
      findReview: findReview, reviewStats: reviewStats, windowStats: windowStats,
      normSnap: normSnap, snapsGet: snapsGet, snapsSave: snapsSave, snapRecord: snapRecord,
      trendOf: trendOf, avgOf: avgOf, deltaOf: deltaOf, milestoneOf: milestoneOf, insightsOf: insightsOf,
      undoGet: undoGet, undoSet: undoSet, undoClear: undoClear, restoreUndo: restoreUndo,
      jsonPayload: jsonPayload, importJSON: importJSON, reviewMD: reviewMD,
      stateOf: stateOf, mount: mount, VIEWS: VIEWS, migrate: migrate,
      ENTRIES_MAX: ENTRIES_MAX, REVIEWS_MAX: REVIEWS_MAX, SNAPS_MAX: SNAPS_MAX,
    }
  }

  PluginBus.register(api)
})()
