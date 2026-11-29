/* async-form-action.plugin.js — 任务编排台 · v3.0.0
 *
 * 【为什么从"表单动作"变成"编排台"】
 * v1 是一次性动作：填三个框 → 600ms 后批量写任务 → 靠文本模糊撤销。
 * v2 补了事件委托、批次历史、模板草稿，但模板只是"存起来的一段话"，
 * 跑批只有一次 toast，失败没有落点，队列不存在 —— 用户说它"像个半制品"。
 *
 * v3 把它做成**有自己业务实体的模块**：
 *   · templates 模板：名字 / 科目 / 正文 / 条数 / 变量表 / 使用次数，存 ctx.data，
 *     支持 {n} 这类占位符；完整增删改查、复制、改名、删除（可撤销）、按使用次数排序。
 *   · batches 批次：一次执行 = 一个批次，逐条记 pending/running/done/failed/undone，
 *     失败的能单条重试、能删掉；整批可撤销 —— **只撤还没完成的任务**。
 *   · queue 队列：还没开始跑的批次计划，可暂停/继续/清空，与"跑过的批次"严格分开。
 *   · undo 撤销栈：最近 3 次（新建模板 / 删除模板 / 入队 / 执行）可回退。
 *
 * 【兼容契约 · 一个字都不改】
 *   · VERSION 3.0.0，PID 'async-form-action'；
 *   · 工具 id 'async-form-action-page'、面板 id 'af-today'、快捷键 alt+t、config 'maxBatch'；
 *   · 查询 af-last / af-stats / af-undo / af-templates；
 *   · api.actions[0]：type 'batchAddTasks'，needs 仍是 subject(select+options) /
 *     text(text+placeholder) / count(number+placeholder)，run 返回 Promise，
 *     undo 仍是"只动本次新加、且还没完成的任务"；写入仍延迟 600ms，任务字段形状不变。
 *
 * 【数据口径 · 单一来源】
 *   · 任务本体永远现读 ctx.Store；插件只存"哪一批写了哪些 taskId"，不做第二份任务表。
 *   · 模板/批次/队列/撤销栈都写 ctx.data，不进 Store、不参与云同步。
 *   · v2 的 ctx.data('afHistory') 与 v1 的 ctx.keep('afHistory') 首次进入自动迁移成批次，
 *     老记录不丢；老模板按缺省字段补齐。
 */
;(function () {
  'use strict'

  /* ══════════════ 0. 常量 ══════════════ */

  var VERSION = '3.0.0'
  var PID = 'async-form-action'
  var NS = 'af-'
  var SCHEMA = 3

  var K_TEMPLATES = 'afTemplates'   // 模板实体
  var K_BATCHES = 'afBatches'       // 批次实体
  var K_QUEUE = 'afQueue'           // 待执行队列 { paused, items:[plan] }
  var K_UNDO = 'afUndo'             // 撤销栈（最近 3 次）
  var K_DRAFT = 'afDraft'           // 手写草稿
  var K_VIEW = 'afView'
  var K_MIGRATED = 'afMigrated'
  var K_FOCUS = 'afFocus'           // 上次停留的模板/批次

  var ASYNC_MS = 600                // 演示契约：写入延迟，不能改
  var STEP_MS = 220                 // 真实编排：逐条写入的节奏
  var MAX_BATCHES = 40
  var MAX_TEMPLATES = 24
  var MAX_ITEMS = 60
  var MAX_TEXT = 120
  var MAX_VAR = 6
  var MAX_QUEUE = 12
  var MAX_UNDO = 3
  var MAX_BATCH_DEF = 10

  var SUBJECTS = [['math', '数学'], ['eng', '英语'], ['pol', '政治'], ['major', '专业课']]

  /* 模板句式：保留"少打字"的实用性，不是说明书。 */
  var PATTERNS = [
    { name: '专题刷题', tpl: '极限专题 · 第 {n} 组（10 题）' },
    { name: '错题重做', tpl: '错题重做 · {n} 题（限时 20 分钟）' },
    { name: '单词复盘', tpl: '单词复盘 · Unit {n}（80 词）' },
    { name: '背诵检查', tpl: '背诵检查 · {n}（默写关键结论）' }
  ]

  var ITEM_LABEL = { pending: '待执行', running: '写入中', done: '已写入', failed: '失败', undone: '已撤销' }
  var BATCH_LABEL = { pending: '待执行', running: '执行中', paused: '已暂停', done: '已完成', partial: '部分失败', failed: '全部失败', undone: '已撤销' }
  var KIND_LABEL = { 'tpl-new': '新建模板', 'tpl-del': '删除模板', 'plan': '加入队列', 'run': '执行批次' }

  /* ══════════════ 1. 基础工具 ══════════════ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d) }
  function clamp(v, a, b, d) { var n = num(v, d === undefined ? a : d); return Math.max(a, Math.min(b, n)) }
  function clampRaw(v, a, b, d) {
    var n = parseInt(v, 10)
    if (!isFinite(n)) n = d
    return Math.max(a, Math.min(b, n))
  }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function trunc(s, n) {
    s = flat(s)
    return s.length > n ? s.slice(0, n - 1) + '…' : s
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n) }
  function nowTs() { return Date.now() }
  function NL() { return String.fromCharCode(10) }
  function dkey(t) {
    var d = t == null ? new Date() : (t instanceof Date ? t : new Date(t))
    if (isNaN(d.getTime())) d = new Date()
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  function timeText(ts) {
    var d = new Date(num(ts))
    if (isNaN(d.getTime())) return '—'
    return dkey(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }
  function errMsg(e) {
    var s = (e && e.message) ? String(e.message) : String(e || '未知错误')
    return s.slice(0, 120)
  }
  function subjectOK(s) {
    for (var i = 0; i < SUBJECTS.length; i++) if (SUBJECTS[i][0] === s) return true
    return false
  }
  function subjectName(s) {
    for (var i = 0; i < SUBJECTS.length; i++) if (SUBJECTS[i][0] === s) return SUBJECTS[i][1]
    return '数学'
  }
  function I(key, text) {
    try {
      if (typeof U !== 'undefined' && U && typeof U.icon === 'function') {
        var svg = U.icon(key)
        if (svg) return '<span class="' + NS + 'ic" aria-hidden="true">' + svg + '</span>'
      }
    } catch (e) { }
    return '<span class="' + NS + 'ic" aria-hidden="true">' + esc(text || '·') + '</span>'
  }
  function log(ctx, msg) {
    try { if (ctx && typeof ctx.log === 'function') ctx.log(String(msg)) } catch (e) { }
  }
  function toast(ctx, msg, level) {
    try { if (ctx && typeof ctx.notify === 'function') ctx.notify({ title: String(msg), level: level || 'info', timeout: 3200 }); return } catch (e) { }
    try { if (ctx && ctx.Toast && typeof ctx.Toast.show === 'function') ctx.Toast.show(String(msg), level) } catch (e) { }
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
  function safeStore(ctx) {
    try { return (ctx && ctx.Store && typeof ctx.Store.get === 'function') ? (ctx.Store.get() || {}) : {} } catch (e) { return {} }
  }
  function uidOf(ctx) {
    try { if (ctx && typeof ctx.uid === 'function') { var v = ctx.uid(); if (v) return String(v) } } catch (e) { }
    return 'x' + nowTs().toString(36) + Math.floor(Math.random() * 1679616).toString(36)
  }
  function max(ctx) {
    var n = MAX_BATCH_DEF
    try { if (ctx && typeof ctx.config === 'function') n = num(ctx.config('maxBatch'), MAX_BATCH_DEF) } catch (e) { }
    return clamp(n, 1, MAX_ITEMS, MAX_BATCH_DEF)
  }
  function clampCount(ctx, raw) {
    var n = parseInt(raw, 10)
    if (!isFinite(n) || n < 1) n = 1
    return Math.max(1, Math.min(max(ctx), n))
  }
  function download(ctx, name, text, mime) {
    if (!ctx || !ctx.api || typeof ctx.api.download !== 'function') throw new Error('当前环境不支持下载')
    ctx.api.download(name, text, mime)
  }

  /* ══════════════ 2. 模板实体 ══════════════ */

  function normVar(v) {
    if (!v || typeof v !== 'object') return null
    var key = String(v.key == null ? '' : v.key).replace(/[{}]/g, '').trim()
    if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{1,24}$/.test(key)) return null
    var label = flat(v.label).slice(0, 20) || key
    var def = String(v.def == null ? '' : v.def).slice(0, 40)
    return { key: key, label: label, def: def }
  }

  /** 从正文里按出现顺序抽占位符；只认 {字母/数字/下划线/汉字}，避免把公式花括号当变量。 */
  function parseVars(text) {
    var out = [], seen = {}
    var re = /\{([A-Za-z0-9_\u4e00-\u9fa5]{1,24})\}/g
    var s = String(text == null ? '' : text)
    var m
    while ((m = re.exec(s))) {
      var k = m[1]
      if (seen[k]) continue
      seen[k] = 1
      out.push(k)
      if (out.length >= 24) break
    }
    return out
  }

  function normTpl(x) {
    if (!x || typeof x !== 'object') return null
    var text = String(x.text == null ? '' : x.text).slice(0, MAX_TEXT + 80)
    var keys = parseVars(text)
    var keep = {}
    if (Array.isArray(x.vars)) {
      x.vars.forEach(function (v) { var nv = normVar(v); if (nv) keep[nv.key] = nv })
    }
    var vars = []
    keys.forEach(function (k) {
      var o = keep[k]
      vars.push({ key: k, label: o ? o.label : k, def: o ? o.def : '' })
    })
    var name = flat(x.name).slice(0, 30)
    if (!name) name = '未命名模板'
    var t = nowTs()
    return {
      id: String(x.id || ('t' + t.toString(36) + Math.floor(Math.random() * 1679616).toString(36))),
      name: name,
      subject: subjectOK(x.subject) ? x.subject : 'math',
      text: text,
      count: clampRaw(x.count, 1, MAX_ITEMS, 1),
      vars: vars,
      createdAt: num(x.createdAt, t),
      updatedAt: num(x.updatedAt, t),
      uses: Math.max(0, num(x.uses, 0))
    }
  }

  function tplGet(ctx) {
    var arr = dataGet(ctx, K_TEMPLATES, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_TEMPLATES; i++) {
      var t = normTpl(arr[i])
      if (t) out.push(t)
    }
    return out
  }
  function tplSave(ctx, list) {
    var out = (list || []).slice(0, MAX_TEMPLATES)
    dataSet(ctx, K_TEMPLATES, out)
    return out
  }
  function tplUpsert(ctx, tpl) {
    var list = tplGet(ctx), out = [], hit = false
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === tpl.id) { out.push(tpl); hit = true }
      else out.push(list[i])
    }
    if (!hit) out.unshift(tpl)
    return tplSave(ctx, out)
  }
  function findTpl(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]
    return null
  }
  function tplUse(ctx, id) {
    if (!id) return
    var list = tplGet(ctx)
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        list[i].uses = num(list[i].uses, 0) + 1
        list[i].updatedAt = nowTs()
      }
    }
    tplSave(ctx, list)
  }

  /** 模板体检：errors 阻止保存/执行，warns 只提醒。 */
  function tplLint(ctx, tpl, list) {
    var errors = [], warns = []
    var name = flat(tpl.name), text = flat(tpl.text)
    if (!name) errors.push('模板名不能为空 —— 起一个以后能认出来的名字。')
    if (!text) errors.push('模板正文不能为空 —— 这是生成任务的原文。')
    if (text.length > MAX_TEXT) errors.push('模板正文最多 ' + MAX_TEXT + ' 字，当前 ' + text.length + ' 字。')
    var keys = parseVars(text)
    if (keys.length > MAX_VAR) errors.push('占位符最多 ' + MAX_VAR + ' 个，当前 ' + keys.length + ' 个。')
    var raw = parseInt(tpl.count, 10)
    if (!isFinite(raw) || raw < 1) warns.push('条数无效，执行时按 1 条处理。')
    else if (raw > max(ctx)) warns.push('单批上限 ' + max(ctx) + ' 条，执行时会收敛。')
    ;(tpl.vars || []).forEach(function (v) {
      if (!flat(v.label)) warns.push('变量「' + v.key + '」没有说明文字，生成时输入框只显示键名。')
    })
    ;(list || []).forEach(function (x) {
      if (String(x.id) !== String(tpl.id) && flat(x.name).toLowerCase() === name.toLowerCase()) {
        warns.push('已有同名模板「' + name + '」，以后在列表里注意区分。')
      }
    })
    return { ok: !errors.length, errors: errors, warns: warns, keys: keys }
  }

  function varMeta(tpl, key) {
    var vars = (tpl && tpl.vars) || []
    for (var i = 0; i < vars.length; i++) if (vars[i].key === key) return vars[i]
    return { key: key, label: key, def: '' }
  }

  /**
   * 展开模板：变量值优先，缺了用变量默认值；再按条数复制。
   * 有任何变量空着就不生成 —— 宁可报错，也不写半截任务进 Store。
   */
  function expandTpl(ctx, tpl, values) {
    var errors = [], notes = []
    var text = flat(tpl.text)
    if (!text) errors.push('模板正文为空，先把要生成的任务写完整。')
    if (text.length > MAX_TEXT) errors.push('模板正文超过 ' + MAX_TEXT + ' 字，先精简。')
    var keys = parseVars(text)
    if (keys.length > MAX_VAR) errors.push('占位符超过 ' + MAX_VAR + ' 个，拆成两个模板更稳。')
    var rawN = parseInt(tpl.count, 10)
    var n = clampCount(ctx, tpl.count)
    if (isFinite(rawN) && rawN > n) notes.push('单批上限 ' + max(ctx) + ' 条，已按 ' + n + ' 条展开。')
    var filled = text
    keys.forEach(function (k) {
      var raw = values && values[k] != null ? values[k] : ''
      var v = flat(raw)
      if (!v) v = flat(varMeta(tpl, k).def)
      if (!v) errors.push('变量「' + varMeta(tpl, k).label + '」还没填，生成出来会缺一块。')
      filled = filled.split('{' + k + '}').join(v)
    })
    var texts = []
    if (!errors.length) {
      for (var i = 0; i < n; i++) texts.push(n > 1 ? filled + '（' + (i + 1) + '/' + n + '）' : filled)
    }
    return { ok: !errors.length, errors: errors, notes: notes, texts: texts, count: n }
  }

  /* ══════════════ 3. 批次实体 ══════════════ */

  function normItem(x) {
    if (!x || typeof x !== 'object') return null
    var st = (x.status === 'running' || x.status === 'done' || x.status === 'failed' || x.status === 'undone') ? x.status : 'pending'
    return {
      id: String(x.id || ('i' + nowTs().toString(36) + Math.floor(Math.random() * 1296).toString(36))),
      text: String(x.text == null ? '' : x.text).slice(0, MAX_TEXT + 40),
      status: st,
      err: String(x.err == null ? '' : x.err).slice(0, 140),
      taskId: String(x.taskId == null ? '' : x.taskId),
      at: num(x.at, 0)
    }
  }

  function normBatch(x) {
    if (!x || typeof x !== 'object') return null
    var items = []
    if (Array.isArray(x.items)) {
      for (var i = 0; i < x.items.length && items.length < MAX_ITEMS + 20; i++) {
        var it = normItem(x.items[i])
        if (it) items.push(it)
      }
    }
    var st = x.status
    if (st !== 'paused' && st !== 'undone' && st !== 'running' && st !== 'done' && st !== 'failed' && st !== 'partial') st = 'done'
    return {
      id: String(x.id || ('b' + nowTs().toString(36) + Math.floor(Math.random() * 1679616).toString(36))),
      name: String(x.name == null ? '' : x.name).slice(0, 40) || '批量任务',
      templateId: String(x.templateId || ''),
      subject: subjectOK(x.subject) ? x.subject : 'math',
      items: items,
      startedAt: num(x.startedAt, nowTs()),
      endedAt: num(x.endedAt, 0),
      status: st,
      legacy: !!x.legacy
    }
  }

  function batchCounts(b) {
    var c = { total: 0, pending: 0, running: 0, done: 0, failed: 0, undone: 0 }
    ;(b && b.items ? b.items : []).forEach(function (it) {
      c.total++
      if (c[it.status] != null) c[it.status]++
    })
    return c
  }

  function batchStatusOf(b) {
    var c = batchCounts(b)
    if (b.status === 'undone') return 'undone'
    if (b.status === 'paused' && c.pending) return 'paused'
    if (c.running) return 'running'
    if (c.total && c.undone === c.total) return 'undone'
    if (c.failed && c.done) return 'partial'
    if (c.failed && !c.done && !c.pending && !c.running) return 'failed'
    if (c.pending && !c.done && !c.failed) return 'pending'
    if (c.done === c.total && c.total > 0) return 'done'
    if (c.failed) return 'partial'
    return c.done ? 'done' : 'pending'
  }

  function hasPending(b) {
    if (!b) return false
    for (var i = 0; i < b.items.length; i++) if (b.items[i].status === 'pending') return true
    return false
  }
  function undoableCount(b) {
    var n = 0
    ;(b && b.items ? b.items : []).forEach(function (it) { if (it.status === 'done') n++ })
    return n
  }

  function batchGet(ctx) {
    var arr = dataGet(ctx, K_BATCHES, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_BATCHES; i++) {
      var b = normBatch(arr[i])
      if (b) out.push(b)
    }
    out.sort(function (a, b) { return b.startedAt - a.startedAt })
    return out
  }
  function batchSave(ctx, list) {
    var out = (list || []).slice(0, MAX_BATCHES)
    dataSet(ctx, K_BATCHES, out)
    return out
  }
  function findBatch(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]
    return null
  }
  function batchUpsert(ctx, b) {
    var list = batchGet(ctx), out = [], hit = false
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === b.id) { out.push(b); hit = true }
      else out.push(list[i])
    }
    if (!hit) out.unshift(b)
    out.sort(function (a, c) { return c.startedAt - a.startedAt })
    return batchSave(ctx, out)
  }

  /* ══════════════ 4. 队列实体 ══════════════ */

  function normPlan(x) {
    if (!x || typeof x !== 'object') return null
    var texts = []
    if (Array.isArray(x.texts)) {
      for (var i = 0; i < x.texts.length && texts.length < MAX_ITEMS; i++) {
        var t = flat(x.texts[i])
        if (t) texts.push(t)
      }
    }
    if (!texts.length) return null
    return {
      id: String(x.id || ('q' + nowTs().toString(36) + Math.floor(Math.random() * 1296).toString(36))),
      templateId: String(x.templateId || ''),
      templateName: flat(x.templateName).slice(0, 30) || '手写批次',
      subject: subjectOK(x.subject) ? x.subject : 'math',
      texts: texts,
      createdAt: num(x.createdAt, nowTs())
    }
  }

  function queueGet(ctx) {
    var raw = dataGet(ctx, K_QUEUE, null)
    var paused = false, arr = []
    if (Array.isArray(raw)) arr = raw
    else if (raw && typeof raw === 'object') {
      paused = !!raw.paused
      arr = Array.isArray(raw.items) ? raw.items : []
    }
    var items = []
    for (var i = 0; i < arr.length && items.length < MAX_QUEUE; i++) {
      var p = normPlan(arr[i])
      if (p) items.push(p)
    }
    return { paused: paused, items: items }
  }
  function queueSave(ctx, q) {
    var out = { paused: !!(q && q.paused), items: (q && q.items ? q.items : []).slice(0, MAX_QUEUE) }
    dataSet(ctx, K_QUEUE, out)
    return out
  }

  /* ══════════════ 5. 撤销栈（最近 3 次） ══════════════ */

  function undoGet(ctx) {
    var arr = dataGet(ctx, K_UNDO, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_UNDO; i++) {
      var x = arr[i]
      if (!x || typeof x !== 'object') continue
      if (!KIND_LABEL[x.kind]) continue
      out.push({
        id: String(x.id || ('u' + i)),
        kind: x.kind,
        label: String(x.label || KIND_LABEL[x.kind]),
        at: num(x.at, nowTs()),
        payload: (x.payload && typeof x.payload === 'object') ? x.payload : {}
      })
    }
    return out
  }
  function undoSet(ctx, arr) {
    dataSet(ctx, K_UNDO, (arr || []).slice(0, MAX_UNDO))
  }
  function undoPush(ctx, kind, label, payload) {
    var arr = undoGet(ctx)
    arr.unshift({
      id: 'u' + nowTs().toString(36) + Math.floor(Math.random() * 1296).toString(36),
      kind: kind,
      label: String(label || KIND_LABEL[kind] || kind),
      at: nowTs(),
      payload: payload || {}
    })
    undoSet(ctx, arr)
  }
  /** 计划一旦被执行/移除，它的"入队"撤销记录就失效了 —— 顺手清掉，别堵住更早的操作。 */
  function undoDropPlan(ctx, planId) {
    var arr = undoGet(ctx)
    var out = arr.filter(function (u) {
      return !(u.kind === 'plan' && String(u.payload.planId || '') === String(planId))
    })
    if (out.length !== arr.length) undoSet(ctx, out)
  }
  function undoDropAllPlans(ctx) {
    var arr = undoGet(ctx)
    var out = arr.filter(function (u) { return u.kind !== 'plan' })
    if (out.length !== arr.length) undoSet(ctx, out)
  }

  /* ══════════════ 6. 旧数据迁移 ══════════════ */

  function legacyHistory(ctx) {
    var arr = dataGet(ctx, 'afHistory', null)
    if ((!Array.isArray(arr) || !arr.length)) arr = keepGet(ctx, 'afHistory', null)
    return Array.isArray(arr) ? arr : []
  }

  /**
   * v2 的 afHistory 是批次记录（items 里 id=taskId，done=任务是否完成，undone=是否撤回过），
   * 搬成新批次实体；没有 items 的老记录按文本 + 条数补齐，撤销时按文本兜底。
   * 只在 afBatches 从未写过时迁移一次，迁移后不覆盖任何新数据。
   */
  function migrate(ctx) {
    if (num(dataGet(ctx, K_MIGRATED, 0), 0) >= SCHEMA) return 0
    var moved = 0
    if (dataGet(ctx, K_BATCHES, null) == null) {
      var old = legacyHistory(ctx)
      if (old.length) {
        var out = []
        old.forEach(function (r) {
          if (!r || typeof r !== 'object' || r.at == null) return
          var ts = Date.parse(r.at)
          if (!isFinite(ts)) ts = nowTs()
          var items = []
          if (Array.isArray(r.items) && r.items.length) {
            r.items.forEach(function (it) {
              if (!it || it.id == null) return
              items.push({
                id: 'i' + String(it.id),
                text: String(it.text || '').slice(0, MAX_TEXT + 40),
                status: it.undone ? 'undone' : 'done',
                err: '',
                taskId: String(it.id),
                at: ts
              })
            })
          } else {
            var cnt = Math.max(1, num(r.n, 1))
            var base = String(r.text || '（旧记录）')
            for (var i = 0; i < cnt && i < MAX_ITEMS; i++) {
              items.push({
                id: 'i' + String(r.id || ts) + '-' + i,
                text: cnt > 1 ? base + '（' + (i + 1) + '/' + cnt + '）' : base,
                status: r.undone ? 'undone' : 'done',
                err: '',
                taskId: '',
                at: ts
              })
            }
          }
          var b = {
            id: String(r.id || ('b' + ts.toString(36))),
            name: trunc(r.text, 24) || '历史批次',
            templateId: '',
            subject: subjectOK(r.subject) ? r.subject : 'math',
            items: items,
            startedAt: ts,
            endedAt: ts,
            status: r.undone ? 'undone' : 'done',
            legacy: true
          }
          out.push(b)
        })
        if (out.length) {
          batchSave(ctx, out)
          moved = out.length
        }
      }
    }
    /* 老模板同 key，字段缺失由 normTpl 补齐；这里顺手规范化一次。 */
    var rawT = dataGet(ctx, K_TEMPLATES, null)
    if (Array.isArray(rawT) && rawT.length) {
      var ts2 = []
      rawT.forEach(function (x) { var t = normTpl(x); if (t) ts2.push(t) })
      tplSave(ctx, ts2)
    }
    dataSet(ctx, K_MIGRATED, SCHEMA)
    if (moved) log(ctx, '已迁移旧版批次记录 ' + moved + ' 条')
    return moved
  }

  /* ══════════════ 7. Store 写入 / 撤回 ══════════════ */

  function pushTask(ctx, subject, text) {
    if (!ctx || !ctx.Store || typeof ctx.Store.update !== 'function') throw new Error('Store 不可写')
    var id = uidOf(ctx)
    var stampIso = new Date().toISOString()
    ctx.Store.update(function (s) {
      if (!Array.isArray(s.tasks)) s.tasks = []
      var order = 0
      s.tasks.forEach(function (t) {
        if (t && t.order != null && num(t.order, 0) > order) order = num(t.order, 0)
      })
      s.tasks.push({
        id: id,
        subject: subjectOK(subject) ? subject : 'math',
        text: String(text),
        done: false,
        createdAt: stampIso,
        updatedAt: stampIso,
        order: order + 1
      })
    })
    return id
  }
  function taskOf(ctx, id) {
    var tasks = safeStore(ctx).tasks
    if (!Array.isArray(tasks)) return null
    for (var i = 0; i < tasks.length; i++) if (tasks[i] && String(tasks[i].id) === String(id)) return tasks[i]
    return null
  }
  function removeTask(ctx, id) {
    var n = 0
    if (!ctx || !ctx.Store || typeof ctx.Store.update !== 'function') return 0
    ctx.Store.update(function (s) {
      if (!Array.isArray(s.tasks)) return
      var before = s.tasks.length
      s.tasks = s.tasks.filter(function (t) { return !(t && String(t.id) === String(id)) })
      n = before - s.tasks.length
    })
    return n
  }
  function removeByText(ctx, text) {
    var n = 0
    if (!ctx || !ctx.Store || typeof ctx.Store.update !== 'function') return 0
    var want = flat(text)
    if (!want) return 0
    ctx.Store.update(function (s) {
      if (!Array.isArray(s.tasks)) return
      var before = s.tasks.length
      s.tasks = s.tasks.filter(function (t) {
        if (!t || t.done) return true
        var tx = flat(t.text)
        return tx !== want && tx.indexOf(want + '（') !== 0
      })
      n = before - s.tasks.length
    })
    return n
  }

  /** 只撤回仍未完成的条目；已完成的绝不碰。返回实际撤回条数。 */
  function undoBatch(ctx, b) {
    var fresh = findBatch(batchGet(ctx), b.id)
    if (!fresh) return 0
    var n = 0
    fresh.items.forEach(function (it) {
      if (it.status !== 'done') return
      if (it.taskId) {
        var t = taskOf(ctx, it.taskId)
        if (!t) { it.status = 'undone'; it.err = '任务已不在 Store'; return }
        if (t.done) return
        if (removeTask(ctx, it.taskId)) { it.status = 'undone'; it.err = ''; n++ }
      } else {
        n += removeByText(ctx, it.text)
        it.status = 'undone'
      }
    })
    var left = 0
    fresh.items.forEach(function (x) { if (x.status !== 'undone') left++ })
    if (!left) fresh.status = 'undone'
    batchUpsert(ctx, fresh)
    return n
  }

  /** 演示契约的 undo：找最近一批还有未撤销条目的，按同一套语义撤。 */
  function undoLast(ctx) {
    var list = batchGet(ctx)
    for (var i = 0; i < list.length; i++) {
      if (list[i].status === 'undone') continue
      if (!batchCounts(list[i]).done) continue
      return undoBatch(ctx, list[i])
    }
    return 0
  }

  /* ══════════════ 8. 演示契约：addTasks（600ms / Promise / 原字段） ══════════════ */

  function normalizeArgs(ctx, a) {
    a = a || {}
    var subject = subjectOK(a.subject) ? a.subject : 'math'
    var text = flat(a.text)
    if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT)
    return { subject: subject, text: text, n: clampCount(ctx, a.count) }
  }

  /**
   * 保留 v2 行为：600ms 后写入，逐条记成功/失败（失败不阻塞后续），
   * 同时落一个批次实体，让演示写入也能在"批次历史"里回看。
   */
  function addTasks(ctx, a, done) {
    var args = normalizeArgs(ctx, a)
    var timer = setTimeout(function () {
      var items = []
      try {
        for (var i = 0; i < args.n; i++) {
          var text = args.n > 1 ? args.text + '（' + (i + 1) + '/' + args.n + '）' : args.text
          var it = { id: uidOf(ctx), text: text, status: 'pending', err: '', taskId: '', at: 0 }
          try {
            it.taskId = pushTask(ctx, args.subject, text)
            it.status = 'done'
            it.at = nowTs()
          } catch (e) {
            it.status = 'failed'
            it.err = errMsg(e)
            it.at = nowTs()
          }
          items.push(it)
        }
        var b = normBatch({
          id: uidOf(ctx),
          name: trunc(args.text, 24) || '演示写入',
          templateId: '',
          subject: args.subject,
          items: items,
          startedAt: nowTs(),
          endedAt: nowTs(),
          status: 'running'
        })
        b.status = batchStatusOf(b)
        batchUpsert(ctx, b)
        undoPush(ctx, 'run', '演示写入 ' + (batchCounts(b).done) + ' 条', { batchId: b.id })
        var added = items.filter(function (x) { return x.status === 'done' }).map(function (x) { return x.text })
        if (!added.length) done(false, [], b)
        else done(true, added, b)
      } catch (e) {
        done(false, [], null)
      }
    }, ASYNC_MS)
    return timer
  }

  /* ══════════════ 9. 执行器：逐条串行写 Store ══════════════ */

  function newBatchFromPlan(ctx, plan) {
    var t = nowTs()
    var items = plan.texts.map(function (text) {
      return { id: uidOf(ctx), text: text, status: 'pending', err: '', taskId: '', at: 0 }
    })
    return normBatch({
      id: uidOf(ctx),
      name: trunc(plan.templateName || plan.texts[0] || '批量任务', 30) + ' · ' + items.length + ' 条',
      templateId: plan.templateId || '',
      subject: plan.subject,
      items: items,
      startedAt: t,
      endedAt: 0,
      status: 'running'
    })
  }

  /** 写入一条；返回更新后的批次。 */
  function writeItem(ctx, b, itemId) {
    var fresh = findBatch(batchGet(ctx), b.id)
    if (!fresh) return null
    var it = null
    for (var i = 0; i < fresh.items.length; i++) if (fresh.items[i].id === itemId) { it = fresh.items[i]; break }
    if (!it) return fresh
    try {
      it.taskId = pushTask(ctx, fresh.subject, it.text)
      it.status = 'done'
      it.err = ''
      it.at = nowTs()
    } catch (e) {
      it.status = 'failed'
      it.err = errMsg(e)
      it.at = nowTs()
    }
    batchUpsert(ctx, fresh)
    return fresh
  }

  function beginPlan(ctx, S, root, plan, mode) {
    if (!plan || !plan.texts || !plan.texts.length) {
      toast(ctx, '这批没有可执行的内容', 'warn')
      return false
    }
    if (S.run.batchId) {
      toast(ctx, '还有一批正在写入，等它结束或去队列暂停后再开新批', 'warn')
      return false
    }
    var b = newBatchFromPlan(ctx, plan)
    batchUpsert(ctx, b)
    S.run = { batchId: b.id, mode: mode || 'single', busy: false }
    refresh(ctx, S)
    setView(ctx, S, root, 'runs')
    pump(ctx, S, root)
    return true
  }

  function pump(ctx, S, root) {
    if (!S.run.batchId || S.run.busy) return
    S.run.busy = true
    stepPump(ctx, S, root)
  }

  function stepPump(ctx, S, root) {
    var b = findBatch(batchGet(ctx), S.run.batchId)
    if (!b) {
      S.run = { batchId: '', mode: S.run.mode, busy: false }
      paintRun(ctx, S, root)
      return
    }
    if (S.run.mode === 'queue') {
      var q = queueGet(ctx)
      if (q.paused) {
        b.status = 'paused'
        batchUpsert(ctx, b)
        S.run = { batchId: '', mode: 'queue', busy: false }
        softRefresh(ctx, S, root)
        toast(ctx, '队列已暂停：当前这批停在 ' + (batchCounts(b).done + batchCounts(b).failed) + '/' + b.items.length + ' 条，继续后接着写', 'info')
        return
      }
    }
    var idx = -1
    for (var i = 0; i < b.items.length; i++) {
      if (b.items[i].status === 'pending') { idx = i; break }
    }
    if (idx < 0) {
      finishBatch(ctx, S, root, b)
      return
    }
    var itemId = b.items[idx].id
    b.items[idx].status = 'running'
    b.status = 'running'
    batchUpsert(ctx, b)
    paintRun(ctx, S, root)
    setTimeout(function () {
      var cur = findBatch(batchGet(ctx), S.run.batchId)
      if (!cur) {
        S.run = { batchId: '', mode: S.run.mode, busy: false }
        paintRun(ctx, S, root)
        return
      }
      var it = null
      for (var j = 0; j < cur.items.length; j++) if (cur.items[j].id === itemId) { it = cur.items[j]; break }
      if (it && it.status === 'running') writeItem(ctx, cur, itemId)
      paintRun(ctx, S, root)
      stepPump(ctx, S, root)
    }, STEP_MS)
  }

  function finishBatch(ctx, S, root, b) {
    var mode = S.run.mode
    b.endedAt = nowTs()
    b.status = batchStatusOf(b)
    batchUpsert(ctx, b)
    var c = batchCounts(b)
    S.run = { batchId: '', mode: mode, busy: false }
    undoPush(ctx, 'run', '执行「' + trunc(b.name, 18) + '」', { batchId: b.id })
    softRefresh(ctx, S, root)
    if (c.failed) toast(ctx, '写入完成：成功 ' + c.done + ' 条、失败 ' + c.failed + ' 条。失败项在结果里可单条重试', 'warn')
    else toast(ctx, '已写入 ' + c.done + ' 条任务', 'success')
    if (mode === 'queue') {
      setTimeout(function () { startQueuedNext(ctx, S, root) }, 420)
    }
  }

  function startQueuedNext(ctx, S, root) {
    if (S.run.batchId) return
    var q = queueGet(ctx)
    if (q.paused || !q.items.length) {
      S.queue = q
      paintRun(ctx, S, root)
      if (S.view === 'queue') rerenderBody(ctx, S, root)
      return
    }
    var plan = q.items[0]
    q.items = q.items.slice(1)
    queueSave(ctx, q)
    undoDropPlan(ctx, plan.id)
    S.queue = queueGet(ctx)
    beginPlan(ctx, S, root, plan, 'queue')
  }

  function resumeQueue(ctx, S, root) {
    var q = queueGet(ctx)
    q.paused = false
    queueSave(ctx, q)
    if (S.run.batchId) { refresh(ctx, S); rerenderBody(ctx, S, root); return }
    var list = batchGet(ctx)
    var paused = null
    for (var i = 0; i < list.length; i++) {
      if (list[i].status === 'paused' && hasPending(list[i])) { paused = list[i]; break }
    }
    if (paused) {
      paused.status = 'running'
      batchUpsert(ctx, paused)
      S.run = { batchId: paused.id, mode: 'queue', busy: false }
      refresh(ctx, S)
      setView(ctx, S, root, 'runs')
      pump(ctx, S, root)
      toast(ctx, '继续写第 ' + (batchCounts(paused).done + batchCounts(paused).failed + 1) + ' 条', 'info')
      return
    }
    startQueuedNext(ctx, S, root)
  }

  function retryItem(ctx, S, root, batchId, itemId) {
    var b = findBatch(batchGet(ctx), batchId)
    if (!b) { toast(ctx, '这批已不在历史里了', 'warn'); return }
    var it = null
    for (var i = 0; i < b.items.length; i++) if (b.items[i].id === itemId) { it = b.items[i]; break }
    if (!it || it.status !== 'failed') { toast(ctx, '只有失败项可以重试', 'warn'); return }
    it.status = 'running'
    it.err = ''
    batchUpsert(ctx, b)
    paintRun(ctx, S, root)
    setTimeout(function () {
      var cur = findBatch(batchGet(ctx), batchId)
      if (!cur) return
      var again = null
      for (var j = 0; j < cur.items.length; j++) if (cur.items[j].id === itemId) { again = cur.items[j]; break }
      if (!again || again.status !== 'running') return
      try {
        again.taskId = pushTask(ctx, cur.subject, again.text)
        again.status = 'done'
        again.err = ''
        again.at = nowTs()
      } catch (e) {
        again.status = 'failed'
        again.err = errMsg(e)
        again.at = nowTs()
      }
      cur.status = batchStatusOf(cur)
      batchUpsert(ctx, cur)
      softRefresh(ctx, S, root)
      toast(ctx, again.status === 'done' ? '这条已补写成功' : '重试还是失败：' + trunc(again.err, 30), again.status === 'done' ? 'success' : 'danger')
    }, 320)
  }

  function deleteFailedItem(ctx, S, root, batchId, itemId) {
    var b = findBatch(batchGet(ctx), batchId)
    if (!b) return
    var before = b.items.length, removed = false
    b.items = b.items.filter(function (it) {
      if (it.id === itemId && it.status === 'failed') { removed = true; return false }
      return true
    })
    if (!removed) { toast(ctx, '只能删失败项；已写入的条目请用整批撤销', 'warn'); return }
    if (!b.items.length) {
      batchSave(ctx, batchGet(ctx).filter(function (x) { return x.id !== b.id }))
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '这批已没有条目，记录一并移除（Store 里的任务没动）', 'info')
      return
    }
    b.status = batchStatusOf(b)
    batchUpsert(ctx, b)
    softRefresh(ctx, S, root)
    toast(ctx, '已从结果里删掉 ' + (before - b.items.length) + ' 条失败项', 'info')
  }

  function batchUndoAction(ctx, S, root, batchId) {
    var b = findBatch(batchGet(ctx), batchId)
    if (!b) { toast(ctx, '这批已不在历史里了', 'warn'); return }
    if (S.run.batchId === batchId) { toast(ctx, '这批还在写入，先暂停队列再撤销', 'warn'); return }
    if (!undoableCount(b)) { toast(ctx, '这批没有可撤销的已写入条目', 'warn'); return }
    if (!confirmDo(ctx, '撤销这批里"还没完成"的任务？' + NL() + NL()
      + '已完成的任务不会动，已失败的条目也不会动。' + NL() + 'Store 里已删掉的任务无法从这里恢复。')) return
    var n = undoBatch(ctx, b)
    refresh(ctx, S)
    render(root, ctx, S)
    toast(ctx, n ? ('已撤回 ' + n + ' 条未完成任务') : '这批的任务都已完成，没有可撤回的', n ? 'success' : 'info')
  }

  /* ══════════════ 10. 样式 ══════════════ */

  var CSS = [
    '.' + NS + 'page{display:flex;flex-direction:column;gap:12px;max-width:1180px;margin:0 auto}',
    '.' + NS + 'hero{border:1px solid var(--line);border-radius:14px;padding:16px 18px;background:linear-gradient(135deg,var(--glass-bg),transparent)}',
    '.' + NS + 'hero h3{margin:0 0 6px;font-size:16px;display:flex;align-items:center;gap:8px}',
    '.' + NS + 'hero p{margin:0;font-size:12px;line-height:1.8;color:var(--text-secondary);max-width:840px}',
    '.' + NS + 'tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:8px}',
    '.' + NS + 'tab{border:1px solid var(--line);background:transparent;color:var(--text-secondary);border-radius:9px;padding:6px 12px;font-size:12px;cursor:pointer;transition:.16s;display:inline-flex;align-items:center;gap:5px}',
    '.' + NS + 'tab:hover{color:var(--text-primary);border-color:var(--accent-text)}',
    '.' + NS + 'tab.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'card{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--glass-bg)}',
    '.' + NS + 'card h4{margin:0;font-size:13.5px;display:flex;align-items:center;gap:7px}',
    '.' + NS + 'card-hd{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}',
    '.' + NS + 'kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}',
    '.' + NS + 'kpis div{border:1px solid var(--line);border-radius:11px;padding:10px 12px;background:var(--glass-bg)}',
    '.' + NS + 'kpis b{display:block;font-size:19px;line-height:1.35}',
    '.' + NS + 'kpis span{font-size:11px;color:var(--text-secondary);line-height:1.5}',
    '.' + NS + 'form{display:flex;flex-direction:column;gap:10px}',
    '.' + NS + 'form3{display:grid;grid-template-columns:1.2fr .8fr .7fr;gap:10px}',
    '.' + NS + 'field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--text-secondary)}',
    '.' + NS + 'field > span{line-height:1.5}',
    /* 【真机打磨】原来 width:100% 让下拉框/数字框也拉满 1080px，看着像没做完。
     * 现在：文本域占满，其余按内容宽度并设上限。 */
    '.' + NS + 'inp{border:1px solid var(--line);border-radius:8px;padding:7px 10px;background:var(--bg-muted,transparent);color:var(--text-primary);font-size:12px;font-family:inherit;box-sizing:border-box;width:auto;max-width:220px}',
    '.' + NS + 'ta{width:100%;max-width:100%;min-height:64px;max-height:180px}',
    '.' + NS + 'inp[type="number"]{max-width:110px}',
    '.' + NS + 'inp:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'inp:disabled{opacity:.65;cursor:not-allowed}',
    '.' + NS + 'ta{width:100%;min-height:86px;resize:vertical;line-height:1.7}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap;align-items:center}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s;display:inline-flex;align-items:center;gap:5px}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn:disabled{opacity:.45;cursor:not-allowed}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.pri:hover{filter:brightness(1.06);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.danger{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'btn.sm{padding:3px 9px;font-size:11px}',
    '.' + NS + 'vars{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;margin:2px 0}',
    '.' + NS + 'var{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--text-secondary)}',
    '.' + NS + 'chips{display:flex;gap:5px;flex-wrap:wrap;align-items:center}',
    '.' + NS + 'chip{border:1px dashed var(--line);border-radius:99px;padding:1px 8px;font-size:10.5px;color:var(--text-secondary);cursor:pointer;background:transparent}',
    '.' + NS + 'chip:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'tag{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:10px;color:var(--text-secondary);line-height:1.6;white-space:nowrap}',
    '.' + NS + 'tag.ok{color:var(--ok,#2e9e5b);border-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'tag.acc{color:var(--accent-text);border-color:var(--accent-text)}',
    '.' + NS + 'tag.warn{color:var(--warning,#c98a1b);border-color:var(--warning,#c98a1b)}',
    '.' + NS + 'tag.bad{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'st-pending{color:var(--text-secondary);border-color:var(--line)}',
    '.' + NS + 'st-running{color:var(--blue,#3b82f6);border-color:var(--blue,#3b82f6)}',
    '.' + NS + 'st-done{color:var(--ok,#2e9e5b);border-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'st-failed{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'st-undone{color:var(--text-secondary);border-color:var(--line);text-decoration:line-through}',
    '.' + NS + 'st-paused{color:var(--warning,#c98a1b);border-color:var(--warning,#c98a1b)}',
    '.' + NS + 'st-partial{color:var(--warning,#c98a1b);border-color:var(--warning,#c98a1b)}',
    '.' + NS + 'note{display:flex;gap:8px;padding:9px 11px;border-radius:10px;margin:8px 0;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.75}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue,#3b82f6)}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'hintline{color:var(--text-secondary);font-size:11.5px;line-height:1.8;margin:2px 0 0}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.9;padding:16px 8px;text-align:center}',
    '.' + NS + 'prog{height:7px;border-radius:99px;background:var(--line);overflow:hidden;margin:8px 0 4px}',
    '.' + NS + 'prog i{display:block;height:100%;background:var(--accent-text);transition:width .2s ease}',
    '.' + NS + 'prog i.ok{background:var(--ok,#2e9e5b)}',
    '.' + NS + 'prog i.bad{background:var(--danger,#d9534f)}',
    '.' + NS + 'plabel{font-size:11px;color:var(--text-secondary);display:flex;justify-content:space-between;gap:8px}',
    '.' + NS + 'items{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px;max-height:330px;overflow:auto}',
    '.' + NS + 'item{display:flex;gap:8px;align-items:flex-start;border:1px solid var(--line);border-radius:9px;padding:7px 9px;background:var(--glass-bg);font-size:11.5px;line-height:1.6}',
    '.' + NS + 'item.failed{border-color:var(--danger,#d9534f)}',
    '.' + NS + 'item.done{opacity:.86}',
    '.' + NS + 'item.undone{opacity:.55}',
    '.' + NS + 'item.undone b{text-decoration:line-through}',
    '.' + NS + 'dot{width:7px;height:7px;border-radius:99px;background:var(--line);margin-top:6px;flex:none}',
    '.' + NS + 'item.running .' + NS + 'dot{background:var(--blue,#3b82f6)}',
    '.' + NS + 'item.done .' + NS + 'dot{background:var(--ok,#2e9e5b)}',
    '.' + NS + 'item.failed .' + NS + 'dot{background:var(--danger,#d9534f)}',
    '.' + NS + 'item b{flex:1;min-width:0;font-weight:500;word-break:break-word}',
    '.' + NS + 'itemst{font-size:10.5px;color:var(--text-secondary);opacity:.7;flex:0 0 auto}',
    '.' + NS + 'err{flex:none;color:var(--danger,#d9534f);font-size:10.5px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.' + NS + 'tplrow{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line);border-radius:10px;padding:10px 11px;background:var(--glass-bg)}',
    '.' + NS + 'tplrow + .' + NS + 'tplrow{margin-top:7px}',
    '.' + NS + 'tplmain{flex:1;min-width:0}',
    '.' + NS + 'tplname{font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    '.' + NS + 'tpltext{font-size:11.5px;color:var(--text-secondary);line-height:1.6;margin-top:3px;word-break:break-word}',
    '.' + NS + 'tplmeta{display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-top:5px;font-size:10.5px;color:var(--text-secondary)}',
    '.' + NS + 'tplact{display:flex;flex-direction:column;gap:4px;flex:none}',
    '.' + NS + 'qrow{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--glass-bg)}',
    '.' + NS + 'qrow + .' + NS + 'qrow{margin-top:7px}',
    '.' + NS + 'qmain{flex:1;min-width:0}',
    '.' + NS + 'qname{font-size:12.5px;font-weight:600;display:flex;gap:6px;align-items:center;flex-wrap:wrap}',
    '.' + NS + 'qtext{font-size:11.5px;color:var(--text-secondary);line-height:1.65;margin-top:3px;white-space:pre-wrap;word-break:break-word}',
    '.' + NS + 'qact{display:flex;flex-direction:column;gap:4px;flex:none}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px;white-space:nowrap}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line);vertical-align:middle}',
    '.' + NS + 'table tr:hover td{background:var(--bg-muted,rgba(0,0,0,.02))}',
    '.' + NS + 'undobar{display:flex;gap:8px;align-items:center;justify-content:space-between;border:1px solid var(--line);border-left:3px solid var(--accent-text);border-radius:9px;padding:7px 10px;font-size:11.5px;background:var(--glass-bg);flex-wrap:wrap}',
    '.' + NS + 'undolist{display:flex;flex-direction:column;gap:7px}',
    '.' + NS + 'undorow{display:flex;gap:9px;align-items:center;border:1px solid var(--line);border-radius:9px;padding:8px 10px;background:var(--glass-bg);font-size:12px}',
    '.' + NS + 'undorow.top{border-color:var(--accent-text)}',
    '.' + NS + 'undorow .n{flex:1;min-width:0}',
    '.' + NS + 'settings .row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px;line-height:1.7}',
    '.' + NS + 'settings .row:last-child{border-bottom:0}',
    '.' + NS + 'settings .k{color:var(--text-secondary);flex:none}',
    '.' + NS + 'settings .v{text-align:right;word-break:break-word}',
    '.' + NS + 'panel{display:flex;flex-direction:column;gap:6px;font-size:12px}',
    '.' + NS + 'panel-hd{display:flex;justify-content:space-between;align-items:center;gap:8px}',
    '.' + NS + 'panel-line{font-size:11px;color:var(--text-secondary);line-height:1.7}',
    '.' + NS + 'ic{display:inline-flex;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}.' + NS + 'form3{grid-template-columns:1fr}.' + NS + 'tplact,.' + NS + 'qact{flex-direction:row;flex-wrap:wrap}}'
  ].join(NL())

  function style(ctx) {
    try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'af-orchestra') } catch (e) { }
  }

  /* ══════════════ 11. 校验 / 草稿 / 生成态 ══════════════ */

  function blankTpl() {
    return { id: '', name: '', subject: 'math', text: '', count: 1, vars: [], createdAt: 0, updatedAt: 0, uses: 0 }
  }

  function draftGet(ctx) {
    var d = keepGet(ctx, K_DRAFT, null)
    if (!d || typeof d !== 'object') d = {}
    return {
      subject: subjectOK(d.subject) ? d.subject : 'math',
      text: String(d.text == null ? '' : d.text),
      count: clampRaw(d.count, 1, MAX_ITEMS, 1)
    }
  }
  function draftSave(ctx, d) { keepSet(ctx, K_DRAFT, d) }

  function validateDraft(ctx, d) {
    var errors = [], notes = []
    var text = flat(d.text)
    var n = clampCount(ctx, d.count)
    if (!text) errors.push('任务内容不能为空，写一句要做的事再添加。')
    if (text.length > MAX_TEXT) errors.push('任务内容最多 ' + MAX_TEXT + ' 字，当前 ' + text.length + ' 字。')
    var rawN = parseInt(d.count, 10)
    if (!isFinite(rawN) || rawN < 1) notes.push('数量无效，已按 1 项处理。')
    else if (rawN !== n) notes.push('数量已按上限 ' + max(ctx) + ' 收敛为 ' + n + ' 项。')
    if (!subjectOK(d.subject)) notes.push('科目无效，已按数学处理。')
    return { ok: !errors.length, errors: errors, notes: notes, subject: subjectOK(d.subject) ? d.subject : 'math', n: n, text: text }
  }

  function previewOf(ctx, d) {
    var v = validateDraft(ctx, d)
    var out = []
    for (var i = 0; i < v.n; i++) out.push(v.n > 1 ? v.text + '（' + (i + 1) + '/' + v.n + '）' : v.text)
    return out
  }

  function currentTpl(ctx, S) {
    if (!S.templates.length) return null
    var t = findTpl(S.templates, S.gen.tplId)
    return t || S.templates[0]
  }

  function expandState(ctx, S) {
    var tpl = currentTpl(ctx, S)
    if (!tpl) return { ok: false, errors: ['还没有模板。先到「模板」页新建一个，或用下面的手写批次直接执行。'], notes: [], texts: [], count: 0, tpl: null }
    var r = expandTpl(ctx, tpl, S.gen.values)
    r.tpl = tpl
    return r
  }

  function tplFromEdit(S) {
    var e = S.tplEdit || blankTpl()
    return normTpl({
      id: e.id, name: e.name, subject: e.subject, text: e.text, count: e.count,
      vars: e.vars, createdAt: e.createdAt, updatedAt: nowTs(), uses: e.uses
    })
  }

  function syncEditVars(S) {
    var e = S.tplEdit
    if (!e) return
    var keys = parseVars(e.text)
    var old = {}
    ;(e.vars || []).forEach(function (v) { old[v.key] = v })
    e.vars = keys.map(function (k) {
      var o = old[k]
      return { key: k, label: o ? o.label : k, def: o ? o.def : '' }
    })
  }

  /* ══════════════ 12. 公共 HTML 片段 ══════════════ */

  function tagOf(st) {
    var label = ITEM_LABEL[st] || BATCH_LABEL[st] || st
    return '<span class="' + NS + 'tag st-' + esc(st) + '">' + esc(label) + '</span>'
  }

  function kpiCell(v, label) {
    return '<div><b>' + esc(v) + '</b><span>' + esc(label) + '</span></div>'
  }

  function progressPct(b) {
    var c = batchCounts(b)
    if (!c.total) return 0
    return Math.round((c.done + c.failed + c.undone) / c.total * 100)
  }

  function errorsHTML(v) {
    var out = ''
    if (v.errors && v.errors.length) {
      out += '<div class="' + NS + 'note warn"><div><b>还不能执行</b>' + v.errors.map(esc).join('<br>') + '</div></div>'
    }
    if (v.notes && v.notes.length) {
      out += '<div class="' + NS + 'note info"><div>' + v.notes.map(esc).join('<br>') + '</div></div>'
    }
    return out
  }

  function previewListHTML(texts, emptyText) {
    /* 正文为空时不要渲染"将生成 1 条" + 一个空条目 —— 真机上那会变成一个孤零零的序号 1 */
    var real = (texts || []).filter(function (t) { return String(t == null ? '' : t).trim() })
    if (!real.length) return '<p class="' + NS + 'hintline">' + esc(emptyText || '还没有可预览的条目。') + '</p>'
    texts = real
    var out = ['<div class="' + NS + 'note good" style="margin-bottom:6px"><div><b>将生成 ' + texts.length + ' 条</b>执行时逐条写入，失败不阻塞后面的条目。</div></div>']
    out.push('<ul class="' + NS + 'items">')
    texts.forEach(function (t, i) {
      out.push('<li class="' + NS + 'item pending"><span class="' + NS + 'dot"></span><b>' + esc(t) + '</b><span class="' + NS + 'itemst">' + (i + 1) + '</span></li>')
    })
    out.push('</ul>')
    return out.join('')
  }

  function varsInputsHTML(ctx, S, tpl) {
    if (!tpl) return ''
    if (!tpl.vars.length) return '<p class="' + NS + 'hintline">这个模板没有占位符，可以直接执行。</p>'
    var out = ['<div class="' + NS + 'vars">']
    tpl.vars.forEach(function (v) {
      var raw = S.gen.values[v.key]
      var val = raw != null ? raw : v.def
      out.push('<label class="' + NS + 'var"><span>' + esc(v.label || v.key) + '</span>'
        + '<input class="' + NS + 'inp" data-act="g-var" data-key="' + esc(v.key) + '" value="' + esc(val) + '" placeholder="' + esc(v.def || ('填 ' + v.key)) + '"></label>')
    })
    out.push('</div>')
    return out.join('')
  }

  function varRowsHTML(S) {
    var vars = (S.tplEdit && S.tplEdit.vars) || []
    if (!vars.length) {
      return '<p class="' + NS + 'hintline">正文里写 <b>{n}</b> 这类占位符，这里会自动出现变量行。只支持字母/数字/下划线/汉字，最多 ' + MAX_VAR + ' 个。</p>'
    }
    var out = ['<div class="' + NS + 'vars">']
    vars.forEach(function (v) {
      out.push('<div class="' + NS + 'var"><span>变量 {' + esc(v.key) + '}</span>'
        + '<div style="display:flex;gap:5px">'
        + '<input class="' + NS + 'inp" data-act="tpl-var" data-key="' + esc(v.key) + '" data-f="label" value="' + esc(v.label) + '" placeholder="说明，如 组数" style="flex:1">'
        + '<input class="' + NS + 'inp" data-act="tpl-var" data-key="' + esc(v.key) + '" data-f="def" value="' + esc(v.def) + '" placeholder="默认值" style="width:70px">'
        + '</div></div>')
    })
    out.push('</div>')
    return out.join('')
  }

  function varChipsHTML(S) {
    var vars = (S.tplEdit && S.tplEdit.vars) || []
    if (!vars.length) return '<span class="' + NS + 'tag">暂无占位符</span>'
    return vars.map(function (v) { return '<span class="' + NS + 'tag acc">{' + esc(v.key) + '}</span>' }).join('')
  }

  function itemRowHTML(b, it) {
    var out = ['<li class="' + NS + 'item ' + esc(it.status) + '">']
    out.push('<span class="' + NS + 'dot"></span>')
    out.push('<b>' + esc(it.text || '（空内容）') + '</b>')
    out.push('<span class="' + NS + 'itemst">' + esc(ITEM_LABEL[it.status] || it.status) + '</span>')
    if (it.err) out.push('<span class="' + NS + 'err" title="' + esc(it.err) + '">' + esc(trunc(it.err, 26)) + '</span>')
    if (it.status === 'failed') {
      out.push('<button class="' + NS + 'btn sm" data-act="b-retry" data-rec="' + esc(b.id) + '" data-item="' + esc(it.id) + '">重试</button>')
      out.push('<button class="' + NS + 'btn sm danger" data-act="b-del-item" data-rec="' + esc(b.id) + '" data-item="' + esc(it.id) + '">删掉</button>')
    }
    out.push('</li>')
    return out.join('')
  }

  function batchBodyHTML(ctx, S, b, withActions) {
    var c = batchCounts(b)
    var st = batchStatusOf(b)
    var pct = progressPct(b)
    var out = []
    out.push('<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap">')
    out.push('<div style="min-width:0"><div class="' + NS + 'tplname">' + esc(b.name) + tagOf(st)
      + (b.legacy ? '<span class="' + NS + 'tag">旧版迁移</span>' : '') + '</div>'
      + '<div class="' + NS + 'tplmeta"><span>' + esc(subjectName(b.subject)) + '</span><span>' + timeText(b.startedAt) + '</span>'
      + (b.endedAt ? '<span>结束 ' + timeText(b.endedAt) + '</span>' : '') + '</div></div>')
    out.push('<div class="' + NS + 'chips"><span class="' + NS + 'tag ok">成功 ' + c.done + '</span>'
      + (c.failed ? '<span class="' + NS + 'tag bad">失败 ' + c.failed + '</span>' : '')
      + (c.pending ? '<span class="' + NS + 'tag">待写 ' + c.pending + '</span>' : '')
      + (c.undone ? '<span class="' + NS + 'tag">已撤 ' + c.undone + '</span>' : '') + '</div>')
    out.push('</div>')
    out.push('<div class="' + NS + 'prog"><i class="' + (st === 'failed' ? 'bad' : (st === 'done' ? 'ok' : '')) + '" style="width:' + pct + '%"></i></div>')
    out.push('<div class="' + NS + 'plabel"><span>' + (c.done + c.failed + c.undone) + ' / ' + c.total + ' 条已处理</span><span>' + pct + '%</span></div>')
    if (st === 'running') out.push('<div class="' + NS + 'note info"><div><b>正在逐条写入</b>第 ' + (c.done + c.failed + 1) + ' 条处理中。失败不会中断后面的条目，结束后可以单条重试。</div></div>')
    if (st === 'paused') out.push('<div class="' + NS + 'note info"><div><b>这批暂停了</b>去「队列」点继续，会从下一条待写条目接着跑。</div></div>')
    if (c.failed && st !== 'running') out.push('<div class="' + NS + 'note warn"><div><b>有 ' + c.failed + ' 条没写进去</b>红色条目的「重试」会只补这一条，不影响其他任务。</div></div>')

    out.push('<ul class="' + NS + 'items">')
    var maxShow = 60
    b.items.slice(0, maxShow).forEach(function (it) { out.push(itemRowHTML(b, it)) })
    out.push('</ul>')
    if (b.items.length > maxShow) out.push('<p class="' + NS + 'hintline">只列前 ' + maxShow + ' 条，导出 JSON 能看全部。</p>')

    if (withActions) {
      out.push('<div class="' + NS + 'acts" style="margin-top:10px">')
      if (undoableCount(b)) {
        out.push('<button class="' + NS + 'btn danger" data-act="b-undo" data-rec="' + esc(b.id) + '"' + (S.run.batchId === b.id ? ' disabled' : '') + '>'
          + I('cpUndo', '撤') + ' 撤销未完成的 ' + undoableCount(b) + ' 条</button>')
      }
      out.push('<button class="' + NS + 'btn" data-act="b-export" data-rec="' + esc(b.id) + '">' + I('cpDownload', '出') + ' 导出这批 JSON</button>')
      if (S.view !== 'history') out.push('<button class="' + NS + 'btn" data-act="hist-detail" data-rec="' + esc(b.id) + '">在历史里看</button>')
      out.push('</div>')
    }
    return out.join('')
  }

  function runCardHTML(ctx, S) {
    var b = null
    if (S.run.batchId) b = findBatch(S.batches, S.run.batchId)
    if (!b) b = S.batches.length ? S.batches[0] : null
    if (!b) {
      return '<div class="' + NS + 'empty"><b>还没有执行过批次。</b><br>'
        + '用模板生成一批、或手写几条后点「立即执行」，这里会实时显示每条写到哪、哪条失败、失败原因是什么。</div>'
    }
    return batchBodyHTML(ctx, S, b, true)
  }

  function batchDetailHTML(ctx, S, b) {
    return '<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpFolder', '批') + ' 批次详情</h4>'
      + '<button class="' + NS + 'btn sm" data-act="hist-close">收起</button></div>'
      + batchBodyHTML(ctx, S, b, true) + '</section>'
  }

  /* ══════════════ 13. 视图：建批 ══════════════ */

  function statsOf(S) {
    var submitted = 0, failed = 0, undone = 0
    S.batches.forEach(function (b) {
      var c = batchCounts(b)
      submitted += c.done
      failed += c.failed
      undone += c.undone
    })
    return { submitted: submitted, failed: failed, undone: undone, batches: S.batches.length, queued: S.queue.items.length }
  }

  function viewCreate(ctx, S) {
    var tpl = currentTpl(ctx, S)
    var gen = expandState(ctx, S)
    var st = statsOf(S)
    var out = []

    out.push('<div class="' + NS + 'hero"><h3>' + I('cpBolt', '编') + ' 任务编排台</h3>'
      + '<p>模板先写一次，之后只填变量就能生成一批；执行时逐条写进今日任务，失败的单独重试，整批只撤未完成的。'
      + '模板、批次、队列都存本机插件数据，不占 Store 的额外集合。</p></div>')

    out.push('<div class="' + NS + 'kpis">'
      + kpiCell(S.templates.length, '任务模板')
      + kpiCell(st.queued, '队列待执行')
      + kpiCell(st.batches ? (batchCounts(S.batches[0]).done + '/' + batchCounts(S.batches[0]).total) : '0/0', '最近批次进度')
      + kpiCell(st.submitted, '累计写入任务')
      + '</div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpCopy', '模') + ' 用模板生成一批</h4>'
      + '<span class="' + NS + 'tag">按使用次数排序</span></div>')
    if (!S.templates.length) {
      out.push('<div class="' + NS + 'empty"><b>还没有模板。</b><br>模板就是一段带占位符的任务原文，例如「极限专题 · 第 {n} 组（10 题）」。<br>建好之后，每次只填一个数字就能生成一批。</div>')
      out.push('<div class="' + NS + 'acts"><button class="' + NS + 'btn pri" data-act="tpl-new">' + I('cpPlus', '+') + ' 新建第一个模板</button></div>')
    } else {
      out.push('<div class="' + NS + 'form3">')
      out.push('<label class="' + NS + 'field"><span>模板</span><select class="' + NS + 'inp" data-act="g-tpl">'
        + S.templates.slice().sort(function (a, b) { return b.uses - a.uses }).map(function (t) {
          return '<option value="' + esc(t.id) + '"' + (tpl && tpl.id === t.id ? ' selected' : '') + '>' + esc(t.name) + '（用 ' + t.uses + ' 次）</option>'
        }).join('') + '</select></label>')
      out.push('<label class="' + NS + 'field"><span>本批条数（上限 ' + max(ctx) + '）</span>'
        + '<input class="' + NS + 'inp" type="number" min="1" max="' + max(ctx) + '" data-act="g-count" value="' + esc(S.gen.count || (tpl ? tpl.count : 1)) + '"></label>')
      out.push('<label class="' + NS + 'field"><span>科目</span>'
        + '<input class="' + NS + 'inp" value="' + esc(subjectName(tpl ? tpl.subject : 'math')) + '" disabled></label>')
      out.push('</div>')
      out.push('<div data-gen-vars>' + varsInputsHTML(ctx, S, tpl) + '</div>')
      out.push('<div data-gen-msg>' + errorsHTML(gen) + '</div>')
      out.push('<div data-gen-preview>' + previewListHTML(gen.texts, '填完变量后，这里会列出展开后的每一条任务。') + '</div>')
      out.push('<div class="' + NS + 'acts" style="margin-top:10px">'
        + '<button class="' + NS + 'btn pri" data-act="g-run">' + I('cpPlay', '跑') + ' 立即执行</button>'
        + '<button class="' + NS + 'btn" data-act="g-enqueue">加入队列</button>'
        + (tpl ? '<button class="' + NS + 'btn" data-act="tpl-edit" data-rec="' + esc(tpl.id) + '">编辑这个模板</button>' : '')
        + '<button class="' + NS + 'btn" data-act="tab" data-v="templates">管理模板</button>'
        + '</div>')
    }
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpPencil', '写') + ' 手写一批（不走模板）</h4>'
      + '<span class="' + NS + 'tag">保留 600ms 演示契约</span></div>')
    out.push('<div class="' + NS + 'form">')
    out.push('<label class="' + NS + 'field"><span>科目</span><select class="' + NS + 'inp" data-act="f-subject">'
      + SUBJECTS.map(function (x) { return '<option value="' + x[0] + '"' + (S.draft.subject === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select></label>')
    out.push('<label class="' + NS + 'field"><span>任务内容（最多 ' + MAX_TEXT + ' 字）</span>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="f-text" maxlength="' + MAX_TEXT + '" placeholder="例如：极限专题 · 第 3 组（10 题）">' + esc(S.draft.text) + '</textarea></label>')
    out.push('<label class="' + NS + 'field"><span>数量（上限 ' + max(ctx) + '）</span>'
      + '<input class="' + NS + 'inp" type="number" min="1" max="' + max(ctx) + '" data-act="f-count" value="' + esc(S.draft.count) + '"></label>')
    out.push('</div>')
    out.push('<div data-errors>' + errorsHTML(S.check) + '</div>')
    out.push('<div data-preview>' + previewListHTML(S.preview, '写点内容后这里会预览要生成的任务。') + '</div>')
    out.push('<div class="' + NS + 'acts" style="margin-top:10px">'
      + '<button class="' + NS + 'btn pri" data-act="f-run">' + I('cpPlay', '跑') + ' 立即执行</button>'
      + '<button class="' + NS + 'btn" data-act="f-enqueue">加入队列</button>'
      + '<button class="' + NS + 'btn" data-act="f-demo"' + (S.busy ? ' disabled' : '') + '>按演示契约写入（600ms）</button>'
      + '</div>')
    out.push('<div class="' + NS + 'prog"><i data-progress-bar style="width:' + clamp(S.progress, 0, 100, 0) + '%"></i></div>')
    out.push('<div class="' + NS + 'plabel"><span data-progress-label>' + (S.busy ? ('正在写入，约 ' + ASYNC_MS + 'ms…') : '空闲 · 点「立即执行」开始') + '</span><span data-progress-pct>' + clamp(S.progress, 0, 100, 0) + '%</span></div>')
    out.push('<details style="margin-top:8px"><summary style="font-size:11px;color:var(--text-secondary);cursor:pointer">执行细节 ⓘ</summary>'
      + '<p class="' + NS + 'hintline" style="text-align:left;margin:6px 0 0">执行时逐条写入今日任务；单条失败不阻塞后续，可在「执行台」单独重试。'
      + '撤销只针对还没完成的任务（已完成的不动）。写入延迟 ' + ASYNC_MS + 'ms 是这个插件的演示契约，保持不变。</p></details>')
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpPlay', '台') + ' 最近一批</h4>'
      + '<button class="' + NS + 'btn sm" data-act="tab" data-v="runs">去执行台</button></div>'
      + '<div data-run>' + runCardHTML(ctx, S) + '</div></section>')

    return out.join('')
  }

  /* ══════════════ 14. 视图：模板 ══════════════ */

  function viewTemplates(ctx, S) {
    var e = S.tplEdit || blankTpl()
    var editing = !!e.id
    var list = S.templates.slice().sort(function (a, b) {
      if (b.uses !== a.uses) return b.uses - a.uses
      return b.updatedAt - a.updatedAt
    })
    var out = []

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpPencil', '编') + (editing ? ' 编辑模板' : ' 新建模板') + '</h4>'
      + '<span class="' + NS + 'tag">' + (editing ? ('id ' + esc(e.id)) : '还没保存') + '</span></div>')
    if (S.tplErr) out.push('<div class="' + NS + 'note warn"><div><b>保存失败</b>' + esc(S.tplErr) + '</div></div>')
    out.push('<div class="' + NS + 'form3">')
    out.push('<label class="' + NS + 'field"><span>模板名</span>'
      + '<input class="' + NS + 'inp" data-act="tpl-name" maxlength="30" value="' + esc(e.name) + '" placeholder="如 极限专题刷题"></label>')
    out.push('<label class="' + NS + 'field"><span>科目</span><select class="' + NS + 'inp" data-act="tpl-subject">'
      + SUBJECTS.map(function (x) { return '<option value="' + x[0] + '"' + (e.subject === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select></label>')
    out.push('<label class="' + NS + 'field"><span>默认条数（上限 ' + max(ctx) + '）</span>'
      + '<input class="' + NS + 'inp" type="number" min="1" max="' + max(ctx) + '" data-act="tpl-count" value="' + esc(e.count) + '"></label>')
    out.push('</div>')
    out.push('<label class="' + NS + 'field" style="margin-top:10px"><span>正文（用 {n} 这类占位符，执行前会要求填值）</span>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="tpl-text" maxlength="' + MAX_TEXT + '" placeholder="例如：极限专题 · 第 {n} 组（10 题）">' + esc(e.text) + '</textarea></label>')
    out.push('<div class="' + NS + 'chips" style="margin:6px 0"><span class="' + NS + 'hintline" style="margin:0">识别到的占位符：</span><span data-var-chips>' + varChipsHTML(S) + '</span></div>')
    out.push('<div data-var-editor>' + varRowsHTML(S) + '</div>')
    out.push('<div class="' + NS + 'chips" style="margin-top:8px"><span class="' + NS + 'hintline" style="margin:0">快捷句式：</span>'
      + PATTERNS.map(function (p, i) { return '<button class="' + NS + 'chip" data-act="pat-apply" data-v="' + i + '">' + esc(p.name) + '</button>' }).join('')
      + '</div>')
    out.push('<div class="' + NS + 'acts" style="margin-top:10px">'
      + '<button class="' + NS + 'btn pri" data-act="tpl-save">' + I('cpCheck', '存') + (editing ? ' 保存修改' : ' 保存模板') + '</button>'
      + '<button class="' + NS + 'btn" data-act="tpl-cancel">取消</button>'
      + (editing ? '<button class="' + NS + 'btn" data-act="tpl-apply" data-rec="' + esc(e.id) + '">用这个模板生成</button>' : '')
      + '</div>')
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpFolder', '库') + ' 模板库（' + S.templates.length + '）</h4>'
      + '<span class="' + NS + 'tag">按使用次数排序</span></div>')
    if (!list.length) {
      out.push('<div class="' + NS + 'empty"><b>模板库是空的。</b><br>上面写一个带 {n} 的正文，保存后就会出现在这里。'
        + '模板不是"说明文档"，它每次被执行都会让使用次数 +1，方便你看哪套安排最常用。</div>')
    } else {
      list.forEach(function (t) {
        out.push('<div class="' + NS + 'tplrow"><div class="' + NS + 'tplmain">')
        out.push('<div class="' + NS + 'tplname">' + esc(t.name)
          + '<span class="' + NS + 'tag acc">用 ' + t.uses + ' 次</span>'
          + '<span class="' + NS + 'tag">' + esc(subjectName(t.subject)) + '</span>'
          + '<span class="' + NS + 'tag">' + t.count + ' 条/批</span></div>')
        out.push('<div class="' + NS + 'tpltext">' + esc(t.text || '（正文为空）') + '</div>')
        out.push('<div class="' + NS + 'tplmeta">'
          + t.vars.map(function (v) { return '<span class="' + NS + 'tag">' + esc(v.label || v.key) + '</span>' }).join('')
          + '<span>更新 ' + timeText(t.updatedAt) + '</span></div>')
        out.push('</div><div class="' + NS + 'tplact">')
        if (S.renameId === t.id) {
          out.push('<input class="' + NS + 'inp" data-rename-input maxlength="30" value="' + esc(t.name) + '" style="width:120px">')
          out.push('<button class="' + NS + 'btn sm pri" data-act="tpl-rename-save" data-rec="' + esc(t.id) + '">保存</button>')
          out.push('<button class="' + NS + 'btn sm" data-act="tpl-rename-cancel">取消</button>')
        } else {
          out.push('<button class="' + NS + 'btn sm pri" data-act="tpl-apply" data-rec="' + esc(t.id) + '">用这个生成</button>')
          out.push('<button class="' + NS + 'btn sm" data-act="tpl-edit" data-rec="' + esc(t.id) + '">编辑</button>')
          out.push('<button class="' + NS + 'btn sm" data-act="tpl-rename" data-rec="' + esc(t.id) + '">改名</button>')
          out.push('<button class="' + NS + 'btn sm" data-act="tpl-copy" data-rec="' + esc(t.id) + '">复制</button>')
          out.push('<button class="' + NS + 'btn sm danger" data-act="tpl-del" data-rec="' + esc(t.id) + '">删除</button>')
        }
        out.push('</div></div>')
      })
      out.push('<p class="' + NS + 'hintline">删除模板会进撤销栈（最近 3 次），但已经生成过的批次不受影响。'
        + '改名/复制不会改动历史批次里记录的名字。</p>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 15. 视图：队列 ══════════════ */

  function planPreview(plan) {
    if (!plan || !plan.texts.length) return '（空计划）'
    if (plan.texts.length === 1) return plan.texts[0]
    return plan.texts[0] + ' … 等 ' + plan.texts.length + ' 条'
  }

  function viewQueue(ctx, S) {
    var q = S.queue
    var out = []
    var active = S.run.batchId ? findBatch(S.batches, S.run.batchId) : null
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpFolder', '队') + ' 待执行队列</h3>'
      + '<p>队列里放的是"已经排好、还没开始写"的批次计划；一旦开始执行就会变成批次，离开这里。'
      + '暂停只影响后续条目，已经写进去的任务不会回滚。</p></div>')

    out.push('<div class="' + NS + 'kpis">'
      + kpiCell(q.items.length, '排队计划')
      + kpiCell(q.paused ? '已暂停' : '运行中', '队列状态')
      + kpiCell(active ? (batchCounts(active).done + '/' + batchCounts(active).total) : '—', '当前批次进度')
      + kpiCell(S.batches.length, '历史批次')
      + '</div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpPlay', '控') + ' 队列控制</h4>'
      + '<span class="' + NS + 'tag">' + (q.paused ? '暂停中' : '可执行') + '</span></div>')
    if (q.paused) out.push('<div class="' + NS + 'note info"><div><b>队列已暂停</b>正在写的这一条会写完再停；点「继续队列」从下一条接着跑。</div></div>')
    out.push('<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="q-run-all"' + (!q.items.length || q.paused ? ' disabled' : '') + '>' + I('cpPlay', '跑') + ' 执行全部</button>'
      + (q.paused
        ? '<button class="' + NS + 'btn" data-act="q-resume">继续队列</button>'
        : '<button class="' + NS + 'btn" data-act="q-pause">' + (S.run.batchId ? '当前条写完后暂停' : '暂停队列') + '</button>')
      + '<button class="' + NS + 'btn danger" data-act="q-clear"' + (q.items.length ? '' : ' disabled') + '>清空队列</button>'
      + '<button class="' + NS + 'btn" data-act="tab" data-v="create">去生成一批</button>'
      + '</div>')
    if (!q.items.length) {
      out.push('<div class="' + NS + 'empty"><b>队列是空的。</b><br>在「建批」页填好模板变量后点「加入队列」，计划会先排在这里，不会立刻写 Store。<br>'
        + '适合一次排好几套、确认顺序后再一起跑。</div>')
    } else {
      out.push('<div style="margin-top:10px">')
      q.items.forEach(function (p, i) {
        out.push('<div class="' + NS + 'qrow"><div class="' + NS + 'qmain">')
        out.push('<div class="' + NS + 'qname"><span class="' + NS + 'tag acc">#' + (i + 1) + '</span>' + esc(p.templateName)
          + '<span class="' + NS + 'tag">' + esc(subjectName(p.subject)) + '</span>'
          + '<span class="' + NS + 'tag">' + p.texts.length + ' 条</span></div>')
        out.push('<div class="' + NS + 'qtext">' + esc(planPreview(p)) + '</div>')
        out.push('<div class="' + NS + 'tplmeta"><span>排入 ' + timeText(p.createdAt) + '</span></div>')
        out.push('</div><div class="' + NS + 'qact">')
        out.push('<button class="' + NS + 'btn sm pri" data-act="q-run" data-rec="' + esc(p.id) + '">执行这批</button>')
        out.push('<button class="' + NS + 'btn sm" data-act="q-del" data-rec="' + esc(p.id) + '">移出队列</button>')
        out.push('</div></div>')
      })
      out.push('</div>')
    }
    out.push('</section>')

    if (active) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBolt', '跑') + ' 正在执行</h4>'
        + '<span class="' + NS + 'tag st-running">' + esc(BATCH_LABEL[batchStatusOf(active)] || '执行中') + '</span></div>'
        + '<div data-run>' + batchBodyHTML(ctx, S, active, true) + '</div></section>')
    }
    return out.join('')
  }

  /* ══════════════ 16. 视图：执行台 ══════════════ */

  function viewRuns(ctx, S) {
    var out = []
    var st = statsOf(S)
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpPlay', '台') + ' 执行台</h3>'
      + '<p>每一批逐条串行写入 Store：成功标绿、失败标红并记下原因。失败项可以只重试那一条，'
      + '整批撤销只动还没完成的任务 —— 已经勾掉的任务不会被插件偷偷删掉。</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpiCell(st.batches, '批次总数')
      + kpiCell(st.submitted, '累计已写入')
      + kpiCell(st.failed, '仍失败')
      + kpiCell(st.undone, '已撤销条目')
      + '</div>')
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + (S.run.batchId ? '正在写入' : '最近一批') + '</h4>'
      + '<button class="' + NS + 'btn sm" data-act="tab" data-v="history">看全部历史</button></div>'
      + '<div data-run>' + runCardHTML(ctx, S) + '</div></section>')

    var recent = S.batches.slice(0, 5)
    if (recent.length) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>最近 5 批</h4></div>')
      out.push('<table class="' + NS + 'table"><thead><tr><th>批次</th><th>科目</th><th>进度</th><th>状态</th><th></th></tr></thead><tbody>')
      recent.forEach(function (b) {
        var c = batchCounts(b)
        out.push('<tr><td>' + esc(trunc(b.name, 30)) + '</td><td>' + esc(subjectName(b.subject)) + '</td>'
          + '<td>' + c.done + '/' + c.total + (c.failed ? '（失败 ' + c.failed + '）' : '') + '</td>'
          + '<td>' + tagOf(batchStatusOf(b)) + '</td>'
          + '<td><button class="' + NS + 'btn sm" data-act="hist-detail" data-rec="' + esc(b.id) + '">详情</button></td></tr>')
      })
      out.push('</tbody></table></section>')
    }
    return out.join('')
  }

  /* ══════════════ 17. 视图：历史 ══════════════ */

  function viewHistory(ctx, S) {
    var st = statsOf(S)
    var out = []
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpCal', '史') + ' 批次历史</h3>'
      + '<p>历史是"跑过什么"的账本：每批逐条状态、失败原因、撤销了多少，都在。'
      + '导出 JSON 可留档；回看旧批次不会改动任何任务。</p></div>')
    out.push('<div class="' + NS + 'kpis">'
      + kpiCell(st.batches, '批次')
      + kpiCell(st.submitted, '成功写入')
      + kpiCell(st.failed, '失败条目')
      + kpiCell(st.undone, '已撤销')
      + '</div>')

    if (S.detailId) {
      var d = findBatch(S.batches, S.detailId)
      if (d) out.push(batchDetailHTML(ctx, S, d))
    }

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpFolder', '账') + ' 全部批次（' + S.batches.length + '）</h4>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn sm" data-act="export-json">' + I('cpDownload', '出') + ' 导出全部 JSON</button>'
      + '<button class="' + NS + 'btn sm danger" data-act="clear-hist"' + (S.batches.length ? '' : ' disabled') + '>清空历史</button>'
      + '</div></div>')
    if (!S.batches.length) {
      out.push('<div class="' + NS + 'empty"><b>还没有批次记录。</b><br>执行任意一批后，这里会记下开始/结束时间、逐条结果和失败原因。'
        + '清空历史只删记录，不动 Store 里的任务。</div>')
    } else {
      out.push('<table class="' + NS + 'table"><thead><tr><th>时间</th><th>批次</th><th>科目</th><th>成功</th><th>失败</th><th>状态</th><th>操作</th></tr></thead><tbody>')
      S.batches.forEach(function (b) {
        var c = batchCounts(b)
        out.push('<tr><td style="white-space:nowrap">' + timeText(b.startedAt) + '</td>'
          + '<td>' + esc(trunc(b.name, 32)) + (b.legacy ? ' <span class="' + NS + 'tag">旧</span>' : '') + '</td>'
          + '<td>' + esc(subjectName(b.subject)) + '</td>'
          + '<td>' + c.done + '</td>'
          + '<td>' + (c.failed ? '<span style="color:var(--danger,#d9534f)">' + c.failed + '</span>' : '0') + '</td>'
          + '<td>' + tagOf(batchStatusOf(b)) + '</td>'
          + '<td><div class="' + NS + 'acts">'
          + '<button class="' + NS + 'btn sm" data-act="hist-detail" data-rec="' + esc(b.id) + '">详情</button>'
          + '<button class="' + NS + 'btn sm" data-act="b-export" data-rec="' + esc(b.id) + '">JSON</button>'
          + (undoableCount(b) ? '<button class="' + NS + 'btn sm danger" data-act="b-undo" data-rec="' + esc(b.id) + '">撤销</button>' : '')
          + '</div></td></tr>')
      })
      out.push('</tbody></table>')
      out.push('<p class="' + NS + 'hintline">最多保留最近 ' + MAX_BATCHES + ' 批。清空历史只是删账本，不动任务。</p>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 18. 视图：撤销 ══════════════ */

  function viewUndo(ctx, S) {
    var out = []
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpUndo', '撤') + ' 撤销栈</h3>'
      + '<p>保留最近 ' + MAX_UNDO + ' 次可回退操作：新建模板、删除模板、加入队列、执行批次。'
      + '按后进先出回退；执行批次的撤销只删"还没完成"的任务，已完成的一律不动。</p></div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>最近操作</h4>'
      + '<button class="' + NS + 'btn pri" data-act="undo-top"' + (S.undo.length ? '' : ' disabled') + '>' + I('cpUndo', '撤') + ' 撤销最近一次</button></div>')
    if (!S.undo.length) {
      out.push('<div class="' + NS + 'empty">撤销栈是空的。建模板、删模板、入队或执行一批后，这里会出现可回退记录。</div>')
    } else {
      out.push('<div class="' + NS + 'undolist">')
      S.undo.forEach(function (u, i) {
        out.push('<div class="' + NS + 'undorow' + (i === 0 ? ' top' : '') + '">'
          + '<span class="' + NS + 'tag ' + (i === 0 ? 'acc' : '') + '">' + esc(KIND_LABEL[u.kind] || u.kind) + '</span>'
          + '<span class="n">' + esc(u.label) + '<br><span class="' + NS + 'hintline">' + timeText(u.at) + (i === 0 ? ' · 下一次可撤销' : ' · 要先撤掉更晚的操作') + '</span></span>'
          + (i === 0 ? '<button class="' + NS + 'btn sm pri" data-act="undo-top">撤销</button>' : '<button class="' + NS + 'btn sm" disabled>暂不可撤</button>')
          + '</div>')
      })
      out.push('</div>')
    }
    out.push('</section>')

    var live = S.batches.filter(function (b) { return undoableCount(b) > 0 })
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>可直接撤销的批次（' + live.length + '）</h4>'
      + '<span class="' + NS + 'tag">只撤未完成任务</span></div>')
    if (!live.length) {
      out.push('<div class="' + NS + 'empty">没有可撤的批次。要么任务都已完成，要么都已经撤过了。</div>')
    } else {
      live.slice(0, 10).forEach(function (b) {
        var c = batchCounts(b)
        out.push('<div class="' + NS + 'undorow"><span class="n">' + esc(b.name)
          + '<br><span class="' + NS + 'hintline">' + timeText(b.startedAt) + ' · 成功 ' + c.done + ' / ' + c.total + '</span></span>'
          + '<button class="' + NS + 'btn sm danger" data-act="b-undo" data-rec="' + esc(b.id) + '"' + (S.run.batchId === b.id ? ' disabled' : '') + '>撤销</button></div>')
      })
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 19. 视图：设置 ══════════════ */

  function viewConfig(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpGear', '设') + ' 运行参数</h4></div>')
    out.push('<div class="' + NS + 'settings">')
    out.push('<div class="row"><span class="k">单批上限 maxBatch</span><span class="v">' + max(ctx) + ' 条（由插件配置项控制）</span></div>')
    out.push('<div class="row"><span class="k">演示契约写入延迟</span><span class="v">' + ASYNC_MS + 'ms（actions[0].run 固定延迟，不改）</span></div>')
    out.push('<div class="row"><span class="k">真实编排节奏</span><span class="v">逐条 ' + STEP_MS + 'ms，串行写 Store，失败不阻塞</span></div>')
    out.push('<div class="row"><span class="k">数据上限</span><span class="v">模板 ' + MAX_TEMPLATES + ' · 批次 ' + MAX_BATCHES + ' · 队列 ' + MAX_QUEUE + ' · 撤销栈 ' + MAX_UNDO + '</span></div>')
    out.push('<div class="row"><span class="k">模板存储</span><span class="v">ctx.data(' + K_TEMPLATES + ')，不进 Store</span></div>')
    out.push('<div class="row"><span class="k">批次存储</span><span class="v">ctx.data(' + K_BATCHES + ')，只记 taskId，不存第二份任务</span></div>')
    out.push('</div></section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBolt', '契') + ' 对外契约</h4>'
      + '<span class="' + NS + 'tag">教练会按这个调</span></div>')
    out.push('<div class="' + NS + 'settings">')
    out.push('<div class="row"><span class="k">工具 id</span><span class="v">async-form-action-page</span></div>')
    out.push('<div class="row"><span class="k">面板 id</span><span class="v">af-today</span></div>')
    out.push('<div class="row"><span class="k">快捷键</span><span class="v">alt+t</span></div>')
    out.push('<div class="row"><span class="k">查询</span><span class="v">af-last · af-stats · af-undo · af-templates</span></div>')
    out.push('<div class="row"><span class="k">动作</span><span class="v">actions[0].type = batchAddTasks；needs 仍是 subject/text/count；run 返回 Promise；undo 只撤未完成</span></div>')
    out.push('</div>')
    out.push('<p class="' + NS + 'hintline">设置页只读，是为了让"哪些东西不能改"一眼可见。要改单批上限，去插件中心编辑 maxBatch 配置。</p>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 20. 视图表 / 状态 ══════════════ */

  var VIEWS = [
    { k: 'create', t: '建批', ic: 'cpBolt', f: viewCreate },
    { k: 'templates', t: '模板', ic: 'cpCopy', f: viewTemplates },
    { k: 'queue', t: '队列', ic: 'cpFolder', f: viewQueue },
    { k: 'runs', t: '执行台', ic: 'cpPlay', f: viewRuns },
    { k: 'history', t: '历史', ic: 'cpCal', f: viewHistory },
    { k: 'undo', t: '撤销', ic: 'cpUndo', f: viewUndo },
    { k: 'config', t: '设置', ic: 'cpGear', f: viewConfig }
  ]

  function viewKeys() {
    var out = []
    VIEWS.forEach(function (v) { out.push(v.k) })
    return out
  }

  function refresh(ctx, S) {
    S.max = max(ctx)
    S.draft = draftGet(ctx)
    S.check = validateDraft(ctx, S.draft)
    S.preview = previewOf(ctx, S.draft)
    S.templates = tplGet(ctx)
    S.batches = batchGet(ctx)
    S.queue = queueGet(ctx)
    S.undo = undoGet(ctx)
    if (!S.gen || typeof S.gen !== 'object') S.gen = { tplId: '', values: {}, count: 0 }
    if (!S.gen.values || typeof S.gen.values !== 'object') S.gen.values = {}
    var cur = currentTpl(ctx, S)
    if (!cur) S.gen.tplId = ''
    else if (!findTpl(S.templates, S.gen.tplId)) S.gen.tplId = cur.id
    if (!S.gen.count) S.gen.count = cur ? cur.count : 1
    if (!S.tplEdit) S.tplEdit = blankTpl()
    return S
  }

  function stateOf(ctx) {
    var S = {
      view: 'create',
      draft: { subject: 'math', text: '', count: 1 },
      check: { ok: true, errors: [], notes: [], subject: 'math', n: 1, text: '' },
      preview: [],
      templates: [],
      batches: [],
      queue: { paused: false, items: [] },
      undo: [],
      gen: { tplId: '', values: {}, count: 0 },
      tplEdit: blankTpl(),
      tplErr: '',
      renameId: '',
      detailId: '',
      busy: false,
      progress: 0,
      run: { batchId: '', mode: '', busy: false },
      max: MAX_BATCH_DEF
    }
    var v = keepGet(ctx, K_VIEW, 'create')
    if (viewKeys().indexOf(v) >= 0) S.view = v
    refresh(ctx, S)
    var f = dataGet(ctx, K_FOCUS, null)
    if (f && typeof f === 'object') {
      if (f.detailId) S.detailId = String(f.detailId)
      if (f.tplId && findTpl(S.templates, String(f.tplId))) S.gen.tplId = String(f.tplId)
    }
    return S
  }

  function saveFocus(ctx, S) {
    dataSet(ctx, K_FOCUS, { detailId: S.detailId || '', tplId: S.gen.tplId || '' })
  }

  /* ══════════════ 21. 片段重绘（输入不整页重绘） ══════════════ */

  function paintGen(ctx, S, root) {
    var g = expandState(ctx, S)
    var vars = root.querySelector('[data-gen-vars]')
    if (vars) vars.innerHTML = varsInputsHTML(ctx, S, g.tpl)
    var msg = root.querySelector('[data-gen-msg]')
    if (msg) msg.innerHTML = errorsHTML(g)
    var pv = root.querySelector('[data-gen-preview]')
    if (pv) pv.innerHTML = previewListHTML(g.texts, '填完变量后，这里会列出展开后的每一条任务。')
  }

  function paintDraft(ctx, S, root) {
    S.check = validateDraft(ctx, S.draft)
    S.preview = previewOf(ctx, S.draft)
    var err = root.querySelector('[data-errors]')
    if (err) err.innerHTML = errorsHTML(S.check)
    var pv = root.querySelector('[data-preview]')
    if (pv) pv.innerHTML = previewListHTML(S.preview, '写点内容后这里会预览要生成的任务。')
  }

  function paintVarEditor(ctx, S, root) {
    var ed = root.querySelector('[data-var-editor]')
    if (ed) ed.innerHTML = varRowsHTML(S)
    var chips = root.querySelector('[data-var-chips]')
    if (chips) chips.innerHTML = varChipsHTML(S)
  }

  function paintRun(ctx, S, root) {
    if (!root) return
    S.batches = batchGet(ctx)
    S.queue = queueGet(ctx)
    var nodes = root.querySelectorAll ? root.querySelectorAll('[data-run]') : []
    for (var i = 0; i < nodes.length; i++) nodes[i].innerHTML = runCardHTML(ctx, S)
    if (S.view === 'queue') {
      var qn = root.querySelectorAll ? root.querySelectorAll('[data-queue-badge]') : []
      for (var j = 0; j < qn.length; j++) qn[j].innerHTML = S.queue.items.length + ' 个计划'
    }
  }

  function updateProgress(ctx, S, root) {
    var bar = root.querySelector('[data-progress-bar]')
    if (bar) {
      bar.style.width = clamp(S.progress, 0, 100, 0) + '%'
      bar.className = S.progress >= 100 ? 'ok' : ''
    }
    var lb = root.querySelector('[data-progress-label]')
    if (lb) lb.innerHTML = S.busy ? '正在写入，约 ' + ASYNC_MS + 'ms…' : '空闲 · 点「立即执行」开始'
    var pct = root.querySelector('[data-progress-pct]')
    if (pct) pct.innerHTML = clamp(S.progress, 0, 100, 0) + '%'
  }

  /* ══════════════ 22. 事件 ══════════════ */

  /** 兼容 data-rec / data-id / data-v 三种写法 —— 只读一种会让按钮静默失效。 */
  function recOf(el, value) {
    var id = el && el.getAttribute && (el.getAttribute('data-rec') || el.getAttribute('data-id'))
    return id || value || ''
  }
  function itemOf(el) {
    return (el && el.getAttribute && el.getAttribute('data-item')) || ''
  }

  function enqueuePlan(ctx, S, plan) {
    var q = queueGet(ctx)
    if (q.items.length >= MAX_QUEUE) {
      toast(ctx, '队列最多 ' + MAX_QUEUE + ' 个计划，先执行或清掉一些', 'warn')
      return false
    }
    plan.id = uidOf(ctx)
    plan.createdAt = nowTs()
    q.items.push(plan)
    queueSave(ctx, q)
    undoPush(ctx, 'plan', '加入队列「' + trunc(plan.templateName || plan.texts[0], 20) + '」', { planId: plan.id })
    return true
  }

  function doUndoTop(ctx, S, root) {
    var stack = undoGet(ctx)
    if (!stack.length) { toast(ctx, '撤销栈是空的', 'warn'); return }
    var op = stack[0]
    var r = null
    if (op.kind === 'run') {
      var b = findBatch(batchGet(ctx), String(op.payload.batchId || ''))
      if (!b) { r = { ok: false, msg: '这批记录已不在历史里，撤销无从下手' } }
      else if (S.run.batchId === b.id) { r = { ok: false, msg: '这批还在写，先去队列暂停再撤销' } }
      else if (!undoableCount(b)) { r = { ok: false, msg: '这批的任务都已完成或都撤过了，没有可撤回的' } }
      else {
        var n = undoBatch(ctx, b)
        r = n ? { ok: true, msg: '已撤回 ' + n + ' 条未完成任务' } : { ok: false, msg: '没有可撤回的未完成任务' }
      }
    } else if (op.kind === 'tpl-del') {
      var t = normTpl(op.payload.tpl)
      if (!t) r = { ok: false, msg: '撤销记录里的模板数据坏了' }
      else { tplUpsert(ctx, t); r = { ok: true, msg: '已恢复模板「' + t.name + '」' } }
    } else if (op.kind === 'tpl-new') {
      var id = String(op.payload.tplId || '')
      tplSave(ctx, tplGet(ctx).filter(function (x) { return x.id !== id }))
      r = { ok: true, msg: '已移除刚建的模板' }
    } else if (op.kind === 'plan') {
      var q = queueGet(ctx)
      var pid = String(op.payload.planId || '')
      var before = q.items.length
      q.items = q.items.filter(function (x) { return x.id !== pid })
      queueSave(ctx, q)
      r = before === q.items.length
        ? { ok: false, msg: '这个计划已经不在队列里（可能已执行）' }
        : { ok: true, msg: '已从队列移除' }
    } else {
      r = { ok: false, msg: '未知的撤销类型' }
    }
    if (!r || !r.ok) { toast(ctx, r ? r.msg : '撤销失败', 'warn'); return }
    undoSet(ctx, stack.slice(1))
    refresh(ctx, S)
    render(root, ctx, S)
    toast(ctx, r.msg, 'success')
  }

  function doAct(ctx, S, root, act, value, el) {
    if (act === 'tab') { setView(ctx, S, root, value); return }

    /* ── 模板生成 ── */
    if (act === 'g-run' || act === 'g-enqueue') {
      var g = expandState(ctx, S)
      if (!g.ok) { toast(ctx, g.errors[0] || '还不能执行', 'warn'); paintGen(ctx, S, root); return }
      var tpl = g.tpl
      var plan = { templateId: tpl ? tpl.id : '', templateName: tpl ? tpl.name : '模板批次', subject: tpl ? tpl.subject : 'math', texts: g.texts }
      if (act === 'g-enqueue') {
        if (enqueuePlan(ctx, S, plan)) {
          tplUse(ctx, plan.templateId)
          refresh(ctx, S)
          render(root, ctx, S)
          toast(ctx, '已排入队列（' + g.texts.length + ' 条），还没写 Store', 'success')
        }
        return
      }
      tplUse(ctx, plan.templateId)
      S.gen.count = g.count
      beginPlan(ctx, S, root, plan, 'single')
      return
    }

    /* ── 手写批 ── */
    if (act === 'f-run' || act === 'f-enqueue') {
      var v = validateDraft(ctx, S.draft)
      S.check = v
      if (!v.ok) { toast(ctx, v.errors[0], 'warn'); paintDraft(ctx, S, root); return }
      var texts = previewOf(ctx, S.draft)
      var p2 = { templateId: '', templateName: '手写批次', subject: v.subject, texts: texts }
      if (act === 'f-enqueue') {
        if (enqueuePlan(ctx, S, p2)) {
          refresh(ctx, S)
          render(root, ctx, S)
          toast(ctx, '已排入队列（' + texts.length + ' 条）', 'success')
        }
        return
      }
      beginPlan(ctx, S, root, p2, 'single')
      return
    }
    if (act === 'f-demo') {
      if (S.busy) return
      var vd = validateDraft(ctx, S.draft)
      S.check = vd
      if (!vd.ok) { toast(ctx, vd.errors[0], 'warn'); paintDraft(ctx, S, root); return }
      S.busy = true
      S.progress = 6
      updateProgress(ctx, S, root)
      var timer = setInterval(function () {
        if (S.progress < 90) {
          S.progress += 7
          updateProgress(ctx, S, root)
        }
      }, 60)
      addTasks(ctx, S.draft, function (ok, added, rec) {
        clearInterval(timer)
        S.busy = false
        S.progress = ok ? 100 : 0
        refresh(ctx, S)
        if (rec) { S.detailId = rec.id; saveFocus(ctx, S) }
        render(root, ctx, S)
        if (ok) toast(ctx, '已加 ' + added.length + ' 项任务，可撤销', 'success')
        else toast(ctx, '一条都没写进去：检查 Store 是否可写', 'danger')
      })
      return
    }

    /* ── 模板编辑 ── */
    if (act === 'tpl-new') {
      S.tplEdit = blankTpl()
      S.tplErr = ''
      S.renameId = ''
      setView(ctx, S, root, 'templates')
      return
    }
    if (act === 'tpl-edit') {
      var te = findTpl(tplGet(ctx), recOf(el, value))
      if (!te) return
      S.tplEdit = { id: te.id, name: te.name, subject: te.subject, text: te.text, count: te.count, vars: te.vars.slice(), createdAt: te.createdAt, updatedAt: te.updatedAt, uses: te.uses }
      S.tplErr = ''
      setView(ctx, S, root, 'templates')
      return
    }
    if (act === 'tpl-apply') {
      var ta = findTpl(tplGet(ctx), recOf(el, value))
      if (!ta) return
      S.gen.tplId = ta.id
      S.gen.values = {}
      S.gen.count = ta.count
      refresh(ctx, S)
      setView(ctx, S, root, 'create')
      toast(ctx, '已套用「' + ta.name + '」，填变量后执行', 'info')
      return
    }
    if (act === 'tpl-copy') {
      var tc = findTpl(tplGet(ctx), recOf(el, value))
      if (!tc) return
      var copy = normTpl({
        name: tc.name + ' 副本', subject: tc.subject, text: tc.text, count: tc.count,
        vars: tc.vars.slice(), uses: 0
      })
      tplUpsert(ctx, copy)
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '已复制为「' + copy.name + '」', 'success')
      return
    }
    if (act === 'tpl-del') {
      var td = findTpl(tplGet(ctx), recOf(el, value))
      if (!td) return
      if (!confirmDo(ctx, '删除模板「' + td.name + '」？' + NL() + NL()
        + '已生成过的批次不受影响；删除后可在「撤销」里恢复（只保留最近 3 次）。')) return
      undoPush(ctx, 'tpl-del', '删除模板「' + td.name + '」', { tpl: td })
      tplSave(ctx, tplGet(ctx).filter(function (x) { return x.id !== td.id }))
      if (S.tplEdit && S.tplEdit.id === td.id) S.tplEdit = blankTpl()
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '已删除模板，可撤销', 'info')
      return
    }
    if (act === 'tpl-rename') {
      S.renameId = recOf(el, value)
      render(root, ctx, S)
      setTimeout(function () {
        var inp = root.querySelector('[data-rename-input]')
        if (inp && inp.focus) { inp.focus(); inp.select && inp.select() }
      }, 0)
      return
    }
    if (act === 'tpl-rename-cancel') { S.renameId = ''; render(root, ctx, S); return }
    if (act === 'tpl-rename-save') {
      var rid = recOf(el, value)
      var inp2 = root.querySelector('[data-rename-input]')
      var nm = flat(inp2 ? inp2.value : '')
      if (!nm) { toast(ctx, '名字不能为空', 'warn'); return }
      var list = tplGet(ctx), hit = false
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === rid) { list[i].name = nm.slice(0, 30); list[i].updatedAt = nowTs(); hit = true }
      }
      if (!hit) return
      tplSave(ctx, list)
      S.renameId = ''
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '已改名', 'success')
      return
    }
    if (act === 'tpl-save') {
      if (!flat(S.tplEdit && S.tplEdit.name)) {
        S.tplErr = '模板名不能为空 —— 起一个以后能认出来的名字。'
        refresh(ctx, S)
        render(root, ctx, S)
        toast(ctx, S.tplErr, 'warn')
        return
      }
      var tpl = tplFromEdit(S)
      var l = tplLint(ctx, tpl, tplGet(ctx))
      S.tplErr = ''
      if (!l.ok) {
        S.tplErr = l.errors.join('；')
        refresh(ctx, S)
        render(root, ctx, S)
        toast(ctx, l.errors[0], 'warn')
        return
      }
      var isNew = !S.tplEdit.id
      tplUpsert(ctx, tpl)
      if (isNew) undoPush(ctx, 'tpl-new', '新建模板「' + tpl.name + '」', { tplId: tpl.id })
      S.tplEdit = blankTpl()
      S.tplErr = ''
      refresh(ctx, S)
      if (!S.gen.tplId) S.gen.tplId = tpl.id
      render(root, ctx, S)
      toast(ctx, '模板已保存' + (l.warns.length ? '（' + l.warns.length + ' 条提醒）' : ''), 'success')
      return
    }
    if (act === 'tpl-cancel') {
      S.tplEdit = blankTpl()
      S.tplErr = ''
      S.renameId = ''
      refresh(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'pat-apply') {
      var p = PATTERNS[clampRaw(value, 0, PATTERNS.length - 1, 0)]
      if (!p) return
      if (S.view === 'templates') {
        S.tplEdit.text = p.tpl
        syncEditVars(S)
        var tx = root.querySelector('[data-act="tpl-text"]')
        if (tx) tx.value = p.tpl
        paintVarEditor(ctx, S, root)
      } else {
        S.draft.text = p.tpl
        draftSave(ctx, S.draft)
        var fx = root.querySelector('[data-act="f-text"]')
        if (fx) fx.value = p.tpl
        paintDraft(ctx, S, root)
      }
      return
    }

    /* ── 队列 ── */
    if (act === 'q-pause') {
      var q0 = queueGet(ctx)
      if (q0.paused) { resumeQueue(ctx, S, root); return }
      if (S.run.batchId && S.run.mode !== 'queue') {
        toast(ctx, '这是单批执行，不受队列暂停影响；要暂停请从队列发起的批次', 'warn')
        return
      }
      q0.paused = true
      queueSave(ctx, q0)
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, S.run.batchId ? '已请求暂停：当前这条写完后停下' : '队列已暂停', 'info')
      return
    }
    if (act === 'q-resume') { resumeQueue(ctx, S, root); return }
    if (act === 'q-run-all') {
      var qa = queueGet(ctx)
      if (!qa.items.length) { toast(ctx, '队列是空的', 'warn'); return }
      if (qa.paused) { toast(ctx, '队列是暂停态，先点继续', 'warn'); return }
      if (S.run.batchId) { toast(ctx, '还有一批在写，等它结束', 'warn'); return }
      startQueuedNext(ctx, S, root)
      return
    }
    if (act === 'q-run') {
      var qb = queueGet(ctx)
      var pid = recOf(el, value)
      var plan = null
      for (var i2 = 0; i2 < qb.items.length; i2++) if (qb.items[i2].id === pid) plan = qb.items[i2]
      if (!plan) { toast(ctx, '这个计划已经不在队列里', 'warn'); refresh(ctx, S); render(root, ctx, S); return }
      if (S.run.batchId) { toast(ctx, '还有一批正在写入，等它结束再执行这个计划', 'warn'); return }
      qb.items = qb.items.filter(function (x) { return x.id !== pid })
      queueSave(ctx, qb)
      undoDropPlan(ctx, pid)
      beginPlan(ctx, S, root, plan, 'single')
      return
    }
    if (act === 'q-del') {
      var qc = queueGet(ctx)
      var did = recOf(el, value)
      var beforeQ = qc.items.length
      qc.items = qc.items.filter(function (x) { return x.id !== did })
      if (qc.items.length === beforeQ) return
      queueSave(ctx, qc)
      undoDropPlan(ctx, did)
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '已移出队列', 'info')
      return
    }
    if (act === 'q-clear') {
      var qd = queueGet(ctx)
      if (!qd.items.length) return
      if (!confirmDo(ctx, '清空队列里的 ' + qd.items.length + ' 个计划？' + NL() + NL()
        + '只删"还没开始跑"的排期，已执行批次和 Store 里的任务都不动。')) return
      queueSave(ctx, { paused: qd.paused, items: [] })
      undoDropAllPlans(ctx)
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '队列已清空', 'info')
      return
    }

    /* ── 批次 ── */
    if (act === 'b-retry') { retryItem(ctx, S, root, recOf(el, value), itemOf(el)); return }
    if (act === 'b-del-item') { deleteFailedItem(ctx, S, root, recOf(el, value), itemOf(el)); return }
    if (act === 'b-undo') { batchUndoAction(ctx, S, root, recOf(el, value)); return }
    if (act === 'b-export') {
      var be = findBatch(batchGet(ctx), recOf(el, value))
      if (!be) return
      exportBatches(ctx, [be], '批次_' + trunc(be.name, 14))
      return
    }
    if (act === 'b-detail' || act === 'hist-detail') {
      S.detailId = recOf(el, value)
      saveFocus(ctx, S)
      if (S.view !== 'history') setView(ctx, S, root, 'history')
      else render(root, ctx, S)
      return
    }
    if (act === 'hist-close') { S.detailId = ''; saveFocus(ctx, S); render(root, ctx, S); return }
    if (act === 'export-json') {
      exportAll(ctx, S)
      return
    }
    if (act === 'clear-hist') {
      if (!S.batches.length) return
      if (!confirmDo(ctx, '清空 ' + S.batches.length + ' 条批次历史？' + NL() + NL()
        + '只删账本，Store 里的任务和模板都保留；这个操作不进撤销栈。')) return
      batchSave(ctx, [])
      S.detailId = ''
      refresh(ctx, S)
      render(root, ctx, S)
      toast(ctx, '批次历史已清空（任务没动）', 'info')
      return
    }

    /* ── 撤销 ── */
    if (act === 'undo-top') { doUndoTop(ctx, S, root); return }
  }

  function onInput(ctx, S, root, el) {
    if (!el || !el.getAttribute) return
    var act = el.getAttribute('data-act')
    if (!act) return

    if (act === 'f-text') { S.draft.text = el.value; draftSave(ctx, S.draft); paintDraft(ctx, S, root); return }
    if (act === 'f-count') { S.draft.count = clampRaw(el.value, 1, MAX_ITEMS, 1); draftSave(ctx, S.draft); paintDraft(ctx, S, root); return }
    if (act === 'g-count') { S.gen.count = clampRaw(el.value, 1, MAX_ITEMS, 1); paintGen(ctx, S, root); return }
    if (act === 'g-var') {
      var k = el.getAttribute('data-key') || ''
      if (k) S.gen.values[k] = el.value
      paintGen(ctx, S, root)
      return
    }
    if (act === 'tpl-name') { S.tplEdit.name = el.value; return }
    if (act === 'tpl-text') {
      S.tplEdit.text = el.value
      syncEditVars(S)
      paintVarEditor(ctx, S, root)
      return
    }
    if (act === 'tpl-count') { S.tplEdit.count = clampRaw(el.value, 1, MAX_ITEMS, 1); return }
    if (act === 'tpl-var') {
      var key = el.getAttribute('data-key') || ''
      var f = el.getAttribute('data-f') || ''
      var vars = S.tplEdit.vars || []
      for (var i = 0; i < vars.length; i++) {
        if (vars[i].key === key) {
          if (f === 'label') vars[i].label = el.value
          else if (f === 'def') vars[i].def = el.value
        }
      }
      return
    }
  }

  function onChange(ctx, S, root, el) {
    if (!el || !el.getAttribute) return
    var act = el.getAttribute('data-act')
    if (act === 'g-tpl') {
      S.gen.tplId = el.value
      S.gen.values = {}
      var t = findTpl(S.templates, el.value)
      S.gen.count = t ? t.count : 1
      refresh(ctx, S)
      rerenderBody(ctx, S, root)
      return
    }
    if (act === 'f-subject') {
      S.draft.subject = subjectOK(el.value) ? el.value : 'math'
      draftSave(ctx, S.draft)
      S.check = validateDraft(ctx, S.draft)
      rerenderBody(ctx, S, root)
      return
    }
    if (act === 'tpl-subject') { S.tplEdit.subject = subjectOK(el.value) ? el.value : 'math'; return }
  }

  function rerenderBody(ctx, S, root) {
    var page = root.querySelector('[data-region="body"]')
    if (!page) { render(root, ctx, S); return }
    var cur = null
    for (var i = 0; i < VIEWS.length; i++) if (VIEWS[i].k === S.view) cur = VIEWS[i]
    if (!cur) return
    try { page.innerHTML = cur.f(ctx, S) } catch (e) { render(root, ctx, S) }
  }

  function softRefresh(ctx, S, root) {
    refresh(ctx, S)
    var focused = null
    try { focused = root.querySelector('input:focus,textarea:focus') } catch (e) { }
    if (focused) paintRun(ctx, S, root)
    else render(root, ctx, S)
  }

  function bindRegion(root, ctx, S) {
    if (!root || root.__afBound) return
    root.__afBound = true
    root.__afClick = function (ev) {
      var t = ev.target
      for (var i = 0; i < 7 && t && t !== root; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        doAct(ctx, S, root, a, t.getAttribute('data-v'), t)
        return
      }
    }
    root.__afInput = function (ev) { onInput(ctx, S, root, ev.target) }
    root.__afChange = function (ev) {
      var el = ev.target
      if (el && el.getAttribute && el.getAttribute('data-act')) onChange(ctx, S, root, el)
    }
    root.addEventListener('click', root.__afClick)
    root.addEventListener('input', root.__afInput)
    root.addEventListener('change', root.__afChange)
  }

  function setView(ctx, S, root, v) {
    if (viewKeys().indexOf(v) < 0) return
    S.view = v
    keepSet(ctx, K_VIEW, v)
    render(root, ctx, S)
  }

  function render(root, ctx, S) {
    if (!root) return
    refresh(ctx, S)
    var header = '<div class="' + NS + 'tabs" role="tablist">'
    VIEWS.forEach(function (v) {
      header += '<button class="' + NS + 'tab' + (S.view === v.k ? ' on' : '') + '" data-act="tab" data-v="' + v.k
        + '" role="tab" aria-selected="' + (S.view === v.k ? 'true' : 'false') + '">' + I(v.ic, v.t) + ' ' + esc(v.t) + '</button>'
    })
    header += '</div>'

    var undoBar = ''
    if (S.undo.length) {
      var u = S.undo[0]
      undoBar = '<div class="' + NS + 'undobar"><span>' + I('cpUndo', '撤') + ' 最近：' + esc(u.label)
        + ' <span class="' + NS + 'hintline">' + timeText(u.at) + '</span></span>'
        + '<button class="' + NS + 'btn sm pri" data-act="undo-top">撤销</button></div>'
    }

    var cur = null
    for (var i = 0; i < VIEWS.length; i++) if (VIEWS[i].k === S.view) cur = VIEWS[i]
    if (!cur) cur = VIEWS[0]
    var body = ''
    try { body = cur.f(ctx, S) } catch (e) {
      body = '<div class="' + NS + 'note warn"><div><b>这个视图渲染失败了</b>'
        + esc((e && e.message) || e) + ' —— 切到「建批」还能继续用。</div></div>'
    }
    root.innerHTML = '<div class="' + NS + 'page">' + header + undoBar + '<div data-region="body">' + body + '</div></div>'
    bindRegion(root, ctx, S)
  }

  function mount(el, ctx) {
    style(ctx)
    try { migrate(ctx) } catch (e) { log(ctx, '迁移失败：' + errMsg(e)) }
    var S = stateOf(ctx)
    render(el, ctx, S)
    var onKey = function (ev) {
      if (ev.key === 'Escape') {
        var ae = ev.target
        if (ae && ae.getAttribute && ae.getAttribute('data-act') === 'tpl-text') {
          if (S.tplEdit && S.tplEdit.text !== ae.value) {
            S.tplEdit.text = ae.value
            syncEditVars(S)
          }
        }
      }
      if (ev.key === 'Enter' && ev.ctrlKey && S.view === 'create') {
        var g = expandState(ctx, S)
        if (g.ok) {
          var tpl = g.tpl
          tplUse(ctx, tpl ? tpl.id : '')
          beginPlan(ctx, S, el, { templateId: tpl ? tpl.id : '', templateName: tpl ? tpl.name : '模板批次', subject: tpl ? tpl.subject : 'math', texts: g.texts }, 'single')
        } else {
          toast(ctx, g.errors[0] || '还不能执行', 'warn')
        }
      }
    }
    el.addEventListener('keydown', onKey)
    return function () {
      el.removeEventListener('keydown', onKey)
      if (el.__afClick) el.removeEventListener('click', el.__afClick)
      if (el.__afInput) el.removeEventListener('input', el.__afInput)
      if (el.__afChange) el.removeEventListener('change', el.__afChange)
      el.__afBound = false
      el.innerHTML = ''
    }
  }

  /* ══════════════ 23. 导出 ══════════════ */

  function exportBatches(ctx, list, label) {
    try {
      var payload = {
        schema: SCHEMA,
        exportedAt: new Date().toISOString(),
        kind: label || '批次',
        count: list.length,
        batches: list
      }
      download(ctx, dkey() + '_' + PID + '_' + (label || '批次') + '.json', JSON.stringify(payload, null, 2), 'application/json')
      toast(ctx, '已导出 ' + list.length + ' 批', 'success')
    } catch (e) {
      toast(ctx, '导出失败：' + errMsg(e), 'danger')
    }
  }

  function exportAll(ctx, S) {
    try {
      var payload = {
        schema: SCHEMA,
        exportedAt: new Date().toISOString(),
        kind: '任务编排台',
        templates: tplGet(ctx),
        batches: batchGet(ctx),
        queue: queueGet(ctx),
        stats: (function () {
          var st = { templates: S.templates.length, batches: S.batches.length, queued: S.queue.items.length, written: 0, failed: 0, undone: 0 }
          S.batches.forEach(function (b) {
            var c = batchCounts(b)
            st.written += c.done
            st.failed += c.failed
            st.undone += c.undone
          })
          return st
        })()
      }
      download(ctx, dkey() + '_' + PID + '_编排备份.json', JSON.stringify(payload, null, 2), 'application/json')
      toast(ctx, '已导出模板 ' + payload.templates.length + ' 个、批次 ' + payload.batches.length + ' 条', 'success')
    } catch (e) {
      toast(ctx, '导出失败：' + errMsg(e), 'danger')
    }
  }

  /* ══════════════ 24. 面板 ══════════════ */

  function panelHTML(ctx) {
    var tpls = tplGet(ctx)
    var list = batchGet(ctx)
    var q = queueGet(ctx)
    var last = list.length ? list[0] : null
    var c = last ? batchCounts(last) : null
    var st = last ? batchStatusOf(last) : ''
    return '<div class="' + NS + 'panel">'
      + '<div class="' + NS + 'panel-hd"><span>' + I('cpBolt', '编') + ' 任务编排台</span><b>' + q.items.length + ' 排队</b></div>'
      + '<div class="' + NS + 'panel-line">模板 <b>' + tpls.length + '</b> 个 · 批次 <b>' + list.length + '</b> 批'
      + (q.paused ? ' · 队列已暂停' : '') + '</div>'
      + (last
        ? '<div class="' + NS + 'panel-line">' + esc(trunc(last.name, 22)) + '<br>'
        + esc(BATCH_LABEL[st] || st) + ' · ' + c.done + '/' + c.total + (c.failed ? '（失败 ' + c.failed + '）' : '') + '</div>'
        : '<div class="' + NS + 'panel-line">还没有批次。先用模板生成一批。</div>')
      + (q.paused ? '<div class="' + NS + 'panel-line">队列停着，去「队列」点继续。</div>' : '')
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn sm" data-act="open-tool">打开编排台</button>'
      + '</div>'
      + '</div>'
  }

  /**
   * 面板宿主是 render(ctx, box)：给了 box 就自己写 innerHTML 并绑按钮，
   * 直接调用（无 box）就返回 HTML —— 两种形态都能用。
   */
  function panel(ctx, box) {
    style(ctx)
    var html = panelHTML(ctx)
    if (box && typeof box.innerHTML !== 'undefined') {
      box.innerHTML = html
      try {
        var btns = box.querySelectorAll('[data-act="open-tool"]')
        for (var i = 0; i < btns.length; i++) {
          btns[i].onclick = function () {
            try { ctx.api.goTool('async-form-action-page') } catch (e) { }
          }
        }
      } catch (e) { }
      return ''
    }
    return html
  }

  /* ══════════════ 25. 注册 ══════════════ */

  var api = {
    id: PID,
    name: '异步表单动作',
    version: VERSION,
    author: '内置',
    desc: '任务编排台：模板（带 {var} 占位符）→ 生成批次 → 校验 → 逐条串行写入 Store → 失败单条重试 → 批次历史/整套撤销；'
      + '另有可暂停/继续/清空的待执行队列与最近 3 次撤销栈。任务本体仍只存 Store 一份。',
    tools: [{
      id: 'async-form-action-page',
      title: '任务编排台',
      icon: '' + I('cpBolt', '编') + '',
      mount: function (el, ctx) { return mount(el, ctx) }
    }],
    panels: [{
      id: 'af-today',
      title: '任务编排台',
      icon: '' + I('cpBolt', '编') + '',
      width: 320,
      height: 200,
      render: panel
    }],
    config: [
      { key: 'maxBatch', label: '单批最多生成几条任务', type: 'number', default: MAX_BATCH_DEF }
    ],
    shortcuts: [{
      key: 'alt+t',
      label: '打开任务编排台',
      run: function (ctx) { try { ctx.api.goTool('async-form-action-page') } catch (e) { } }
    }],
    queries: [
      {
        key: 'af-last', label: '最近批量任务', run: function (ctx) {
          var list = batchGet(ctx)
          var q = queueGet(ctx)
          if (!list.length && !q.items.length) return '还没有执行过批次，队列也是空的。先去「任务编排台 → 建批」用模板生成一批。'
          var s = ''
          if (list.length) {
            var b = list[0]
            var c = batchCounts(b)
            s = '最近一批「' + b.name + '」：成功 ' + c.done + ' 条、失败 ' + c.failed + ' 条、待写 ' + c.pending + ' 条，状态' + (BATCH_LABEL[batchStatusOf(b)] || '未知') + '。'
          }
          if (q.items.length) s += '队列里还有 ' + q.items.length + ' 个计划' + (q.paused ? '（已暂停）' : '') + '。'
          return s
        }
      },
      {
        key: 'af-stats', label: '批量任务统计', run: function (ctx) {
          var list = batchGet(ctx)
          var tpls = tplGet(ctx)
          var q = queueGet(ctx)
          var written = 0, failed = 0, undone = 0
          list.forEach(function (b) {
            var c = batchCounts(b)
            written += c.done
            failed += c.failed
            undone += c.undone
          })
          return '任务编排台：模板 ' + tpls.length + ' 个、批次 ' + list.length + ' 批、队列 ' + q.items.length + ' 个'
            + (q.paused ? '（已暂停）' : '') + '。累计写入 ' + written + ' 条，仍失败 ' + failed + ' 条，已撤销 ' + undone + ' 条。'
        }
      },
      {
        key: 'af-undo', label: '可撤销批次', run: function (ctx) {
          var list = batchGet(ctx)
          var stack = undoGet(ctx)
          var live = list.filter(function (b) { return undoableCount(b) > 0 })
          var s = live.length
            ? '有 ' + live.length + ' 批还能撤销未完成任务：' + live.slice(0, 3).map(function (b) { return b.name + '（' + undoableCount(b) + ' 条）' }).join('；') + '。'
            : '当前没有可撤销的批次：任务都完成了，或已经撤过。'
          if (stack.length) s += '撤销栈最近一次是「' + stack[0].label + '」。'
          return s
        }
      },
      {
        key: 'af-templates', label: '批量模板清单', run: function (ctx) {
          var tpls = tplGet(ctx)
          if (!tpls.length) return '还没有任务模板。去「任务编排台 → 模板」新建一个，正文里可用 {n} 这类占位符。'
          return '模板（按使用次数）：' + tpls.slice().sort(function (a, b) { return b.uses - a.uses })
            .slice(0, 8).map(function (t) { return t.name + '（' + t.uses + ' 次，' + t.count + ' 条/批）' }).join('；') + '。'
        }
      }
    ],
    actions: [{
      type: 'batchAddTasks',
      label: '批量加任务',
      auto: false,
      needs: {
        title: '批量加任务',
        fields: [
          {
            key: 'subject', label: '科目', type: 'select',
            options: SUBJECTS.map(function (x) { return { v: x[0], t: x[1] } })
          },
          { key: 'text', label: '任务内容', type: 'text', placeholder: '如：极限专题 20 题' },
          { key: 'count', label: '重复数量', type: 'number', placeholder: '默认 1' }
        ]
      },
      run: function (ctx, a) {
        return new Promise(function (resolve, reject) {
          var v = normalizeArgs(ctx, a)
          if (!v.text) { reject(new Error('任务内容不能为空')); return }
          addTasks(ctx, a, function (ok, added) {
            if (ok) resolve('已加 ' + added.length + ' 项任务')
            else reject(new Error('写入任务失败'))
          })
        })
      },
      undo: function (ctx, a) {
        var n = undoLast(ctx)
        try { log(ctx, '撤销批量加任务 ' + n + ' 项') } catch (e) { }
      }
    }],
    hooks: {},
    memory: '用户装有「任务编排台」（异步表单动作 v3）：它是有自己业务实体的模块 —— '
      + '模板（带 {n} 占位符、可增删改复制改名、按使用次数排序）、批次（逐条写入状态、失败单条重试、整批只撤未完成）、'
      + '待执行队列（可暂停/继续/清空）、最近 3 次撤销栈。数据存插件本机，任务本体仍只在 Store 存一份。'
      + '对外动作仍是 batchAddTasks（600ms Promise，undo 只撤未完成）。'
      + '用户问「最近批量任务」（af-last）、「批量任务统计」（af-stats）、「可撤销批次」（af-undo）、'
      + '「模板清单」（af-templates）时可查。',
    internals: {
      VERSION: VERSION,
      MAX_BATCH_DEF: MAX_BATCH_DEF,
      parseVars: parseVars,
      expandTpl: expandTpl,
      tplGet: tplGet,
      batchGet: batchGet,
      batchStatusOf: batchStatusOf,
      queueGet: queueGet,
      undoGet: undoGet,
      migrate: migrate
    }
  }

  try { if (typeof window !== 'undefined') window.__AF_PLUGIN__ = api } catch (e) { }
  try { if (typeof PluginBus !== 'undefined' && PluginBus && typeof PluginBus.register === 'function') PluginBus.register(api) } catch (e) {
    try { if (typeof console !== 'undefined' && console.warn) console.warn('[async-form-action] register failed', e) } catch (e2) { }
  }
})();
