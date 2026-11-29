/* insight-plugin.plugin.js — 学习档案 · v3.0.0
 *
 * 【为什么从"洞察"变成"档案"】
 * v1 只有一条 focusWeek 查询；v2 补了快照、趋势、待办、AI 周报 —— 但本质仍是**只读看板**：
 * 数字摆得再准，用户在里面做不成任何一件事。想定一个目标、想存一份周报、想记一句
 * "今天发现立体几何辅助线要先找垂足"，都没有地方可放。看完就关掉，什么也不留下。
 *
 * v3 给它自己的业务实体（全部存 ctx.data，独立于 Store）：
 *   · goals  学习目标：标题 / 指标（时长·任务·错题·自定义）/ 目标值 / 周期 / 起止日 / 状态 / 备注。
 *     进度**不由用户手填**：按 metric 从每日快照算增量，并同时给出"时间进度"做对照 ——
 *     只有两者一起看，才知道是"真的超前"还是"时间还没到"。
 *   · reviews 周报档案：AI 生成的、自己手写的，都存成同一形状（结论/趋势/原因/动作/来源/置顶）。
 *     两份周报可以并排比对三段内容，看"这周和上周的判断到底哪里变了"。
 *   · marks  观察笔记：按天的时间线，可打标签、可搜索、可删（可撤销）。
 *
 * 【闭环 · 缺一不可】
 *   目标：新建 → 编辑 → 进度自动算 → 达成/过期自动结算 → 历史回看（可退回进行中）
 *   周报：AI 生成或手写 → 存入档案 → 置顶/编辑 → 两份对比 → 单份或整档导出
 *   笔记：写 → 打标签 → 搜索 → 编辑 → 删除（撤销）
 *   数据：JSON 全量备份（目标+周报+笔记）→ 粘回按 id 合并（新增/覆盖/跳过分别计数）
 *
 * 【兼容契约 · 一个字都不改】
 *   · 工具 id 'insight-page'、面板 'ip-today'、快捷键 alt+i、maintabs 'insight-tab'；
 *   · 查询 key：focusWeek（算法原样）、ip-todo、ip-streak、ip-trend、ip-insights、
 *     ip-exam、ip-goal、ip-source、ip-audit（另加一条 ip-file 读档案摘要）；
 *   · config key：days / autoRecord / warnLowHours / focusOnDue / showPanel；
 *   · 快照仍然每天一条存 ipHistory，趋势与数据体检逻辑保留。
 *
 * 【数据纪律】
 *   目标/周报/笔记**只存本机**（ctx.data），不进 Store 主集合、不参与云同步；
 *   它们不参与任何"当前 KPI"的计算 —— 当前值一律现读 Store，插件永远只有一份事实。
 */
;(function () {
  'use strict'

  var VERSION = '3.0.0'
  var PID = 'insight-plugin'
  var NS = 'ip-'
  var SCHEMA = 3

  var K_HISTORY = 'ipHistory'       // 历史快照（每天一条）
  var K_CFG = 'ipConfig'            // 用户配置
  var K_LAST_VIEW = 'ipLastView'    // 记住上次看的视图
  var K_REVIEW = 'ipReview'         // 最近一次 AI 周报（未归档的临时缓存）
  var K_GOALS = 'ipGoals'           // 目标实体
  var K_REVIEWS = 'ipReviews'       // 周报档案
  var K_MARKS = 'ipMarks'           // 观察笔记
  var K_DRAFT = 'ipDraft'           // 三个编辑器各自的草稿（切视图不丢）
  var K_UNDO = 'ipUndo'             // 最近一次删除（可撤销）

  var MAX_HISTORY = 180             // 半年，超出丢最老的
  var MAX_GOALS = 200
  var MAX_REVIEWS = 120
  var MAX_MARKS = 400
  var MAX_TODO = 60
  var DAY = 86400000

  var PAGE_DEF = { goals: 6, reviews: 5, marks: 10 }

  /* ══════════════ 1. 基础工具（无依赖，可单测） ══════════════ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d) }
  function clamp(v, a, b, d) { var n = num(v, d === undefined ? a : d); return Math.max(a, Math.min(b, n)) }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function trunc(s, n) {
    s = flat(s)
    return s.length > n ? s.slice(0, n - 1) + '…' : s
  }
  function pad2(n) { n = num(n); return (n < 10 ? '0' : '') + n }
  function dkey(t) {
    var d = t == null ? new Date() : (t instanceof Date ? t : new Date(t))
    if (isNaN(d.getTime())) d = new Date()
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  function parseDay(key) {
    var p = String(key || '').split('-')
    return new Date(num(p[0], 1970), num(p[1], 1) - 1, num(p[2], 1))
  }
  function isDay(key) { return /^\d{4}-\d{2}-\d{2}$/.test(String(key || '')) }
  function shiftDay(key, delta) {
    var d = parseDay(isDay(key) ? key : dkey())
    d.setDate(d.getDate() + delta)
    return dkey(d)
  }
  function dayDiff(a, b) {
    var da = Date.UTC(num(String(a).slice(0, 4)), num(String(a).slice(5, 7)) - 1, num(String(a).slice(8, 10)))
    var db = Date.UTC(num(String(b).slice(0, 4)), num(String(b).slice(5, 7)) - 1, num(String(b).slice(8, 10)))
    return Math.round((db - da) / DAY)
  }
  /** 周一起算：周一=0 … 周日=6（与国内"这周"直觉一致，也和 weekRange 配套） */
  function dowOf(day) { var d = parseDay(isDay(day) ? day : dkey()); return (d.getDay() + 6) % 7 }
  function weekRange(day) {
    var k = isDay(day) ? day : dkey()
    var s = shiftDay(k, -dowOf(k))
    return { start: s, end: shiftDay(s, 6) }
  }
  function monthRange(day) {
    var k = isDay(day) ? day : dkey()
    var y = num(String(k).slice(0, 4), 1970)
    var m = num(String(k).slice(5, 7), 1)
    var last = new Date(y, m, 0).getDate()
    return { start: y + '-' + pad2(m) + '-01', end: y + '-' + pad2(m) + '-' + pad2(last) }
  }
  /** ISO 周号 '2026-W48'：周四定年，跨年那一周不会出现两个 W01 */
  function weekKeyOf(day) {
    var d = parseDay(isDay(day) ? day : dkey())
    var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
    var dow = (t.getUTCDay() + 6) % 7
    t.setUTCDate(t.getUTCDate() - dow + 3)
    var y = t.getUTCFullYear()
    var jan4 = new Date(Date.UTC(y, 0, 4))
    var jd = (jan4.getUTCDay() + 6) % 7
    jan4.setUTCDate(jan4.getUTCDate() - jd + 3)
    var w = 1 + Math.round((t.getTime() - jan4.getTime()) / (7 * DAY))
    return y + '-W' + pad2(w)
  }
  function fmtWhen(ts) {
    var d = new Date(num(ts))
    if (isNaN(d.getTime())) return ''
    return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }
  function fmtH(hours) {
    var h = num(hours)
    if (Math.abs(h) >= 100) return String(Math.round(h)) + 'h'
    return (Math.round(h * 10) / 10) + 'h'
  }
  function hashStr(s) {
    var h = 2166136261
    s = String(s)
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
    return h >>> 0
  }
  function uid(prefix) {
    return String(prefix || 'x_') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  }
  /** 图标统一走站内 I()，拿不到就退成文字 —— 绝不写原生 emoji（用户明确要求） */
  function I(key, text) {
    try {
      if (typeof U !== 'undefined' && U && typeof U.icon === 'function') {
        var svg = U.icon(key)
        if (svg) return '<span class="' + NS + 'ic" aria-hidden="true">' + svg + '</span>'
      }
    } catch (e) { /* 沙箱里没有 U 时静默退化 */ }
    return '<span class="' + NS + 'ic" aria-hidden="true">' + esc(text || '·') + '</span>'
  }
  function toast(ctx, msg, level) {
    try {
      if (ctx && typeof ctx.notify === 'function') { ctx.notify({ title: String(msg), level: level || 'info', timeout: 3200 }); return }
    } catch (e) { }
    try { if (ctx && ctx.api && typeof ctx.api.toast === 'function') ctx.api.toast(String(msg), level || 'info') } catch (e) { }
  }
  /** 宿主 api.confirm 是**回调式**（点确定才回调，无参数），不是同步返回 bool。
   *  这里统一封装成 cb 形式，顺便兼容老式同步 confirm（真机没有同步版，只在测试沙箱里可能出现）。 */
  function askConfirm(ctx, title, html, cb) {
    var done = false
    var run = function () { if (!done) { done = true; cb() } }
    try {
      if (ctx && ctx.api && typeof ctx.api.confirm === 'function') {
        var r = ctx.api.confirm(String(title), String(html || ''), run)
        if (r === true) run()
        return
      }
    } catch (e) { }
    try { if (typeof window !== 'undefined' && window.confirm && window.confirm(title)) run() } catch (e) { }
  }

  /* ══════════════ 2. 数据底座：配置 / 快照 ══════════════ */

  function safeStore(ctx) {
    try { return (ctx && ctx.Store && typeof ctx.Store.get === 'function') ? (ctx.Store.get() || {}) : {} }
    catch (e) { return {} }
  }
  function dGet(ctx, key, def) {
    var v = null
    try { v = ctx && typeof ctx.data === 'function' ? ctx.data(key) : null } catch (e) { }
    return v == null ? def : v
  }
  function dSet(ctx, key, val) {
    try { if (ctx && typeof ctx.data === 'function') ctx.data(key, val) } catch (e) { }
    return val
  }
  function cfgGet(ctx) {
    var d = {
      days: 14, autoRecord: true, warnLowHours: 1.5, focusOnDue: true, showPanel: true,
      goalHours: 10, goalTasks: 5
    }
    var got = dGet(ctx, K_CFG, null)
    if (!got || typeof got !== 'object') return d
    if ([7, 14, 30].indexOf(num(got.days, 14)) >= 0) d.days = num(got.days, 14)
    d.autoRecord = got.autoRecord !== false
    d.warnLowHours = clamp(got.warnLowHours, 0, 12, 1.5)
    d.focusOnDue = got.focusOnDue !== false
    d.showPanel = got.showPanel !== false
    d.goalHours = clamp(got.goalHours, 0, 100, 10)
    d.goalTasks = clamp(got.goalTasks, 0, 100, 5)
    return d
  }
  function cfgSet(ctx, patch) {
    var d = cfgGet(ctx)
    Object.keys(patch || {}).forEach(function (k) { if (k in d) d[k] = patch[k] })
    dSet(ctx, K_CFG, d)
    return d
  }

  /**
   * 当前快照：只读 Store，不缓存（缓存 = 第二份事实，会和站内页面数字分叉）。
   * 字段和 v1 保持一致，新增字段都是派生的，不写回 Store。
   */
  function snap(ctx) {
    var s = safeStore(ctx)
    var hours = s.studyHours || {}
    var mins = 0
    Object.keys(hours).forEach(function (k) { mins += num(hours[k]) * 60 })
    var tasks = Array.isArray(s.tasks) ? s.tasks : []
    var done = tasks.filter(function (t) { return t && t.done }).length
    var mistakes = Array.isArray(s.mistakes) ? s.mistakes : []
    var due = mistakes.filter(function (m) { return m && !m.reviewedAt }).length
    var photos = Array.isArray(s.mistakePhotos) ? s.mistakePhotos : []
    /* 拍题待回顾：只做粗筛（有 reviewPlan 且还没全打勾），界面一律标"约" ——
     * 精确判定在 core/photoReview，插件不抄第二份口径。 */
    var photoDue = photos.filter(function (p) {
      if (!p || !p.reviewPlan || !p.reviewPlan.start) return false
      var doneKeys = p.reviewPlan.done || {}
      return [1, 3, 7, 15].some(function (st) { return !doneKeys['d' + st] })
    }).length
    var streak = 0
    try { streak = (ctx && ctx.Store && typeof ctx.Store.studyStreak === 'function') ? num(ctx.Store.studyStreak()) : 0 } catch (e) { }
    var left = 0
    try { left = (ctx && ctx.U && typeof ctx.U.daysTo === 'function') ? num(ctx.U.daysTo((s.settings || {}).examDate)) : 0 } catch (e) { }
    return {
      hours: mins / 60, tasks: tasks.length, done: done,
      rate: tasks.length ? Math.round(done / tasks.length * 100) : 0,
      mistakes: mistakes.length, due: due, photoDue: photoDue,
      vocab: Array.isArray(s.vocab) ? s.vocab.length : 0,
      streak: streak, left: left, raw: hours,
      day: dkey(), at: Date.now()
    }
  }

  function historyGet(ctx) {
    var arr = dGet(ctx, K_HISTORY, null)
    if (!Array.isArray(arr)) return []
    /* 防御脏数据：快照必须带合法 day 且字段可数，否则丢掉（一条坏记录别把趋势图撑塌） */
    return arr.filter(function (x) { return x && typeof x === 'object' && isDay(x.day) })
      .map(function (x) {
        return {
          day: x.day, hours: num(x.hours), tasks: num(x.tasks), done: num(x.done),
          mistakes: num(x.mistakes), due: num(x.due), vocab: num(x.vocab),
          streak: num(x.streak), left: num(x.left), at: num(x.at, Date.now())
        }
      })
      .sort(function (a, b) { return String(a.day).localeCompare(String(b.day)) })
      .slice(-MAX_HISTORY)
  }
  function historySave(ctx, arr) {
    var out = (arr || []).slice(-MAX_HISTORY)
    dSet(ctx, K_HISTORY, out)
    return out
  }
  /** 每天只落一条。force=true 用于手动"记录此刻"（同日覆盖）。 */
  function recordToday(ctx, force) {
    var d = snap(ctx)
    var day = dkey()
    var arr = historyGet(ctx)
    var last = arr.length ? arr[arr.length - 1] : null
    if (last && last.day === day && !force) return arr
    var rec = {
      day: day, hours: d.hours, tasks: d.tasks, done: d.done,
      mistakes: d.mistakes, due: d.due, vocab: d.vocab,
      streak: d.streak, left: d.left, at: d.at
    }
    if (last && last.day === day) arr[arr.length - 1] = rec
    else arr.push(rec)
    return historySave(ctx, arr)
  }

  /* ══════════════ 3. 分析层：趋势 / 判断 / 待办（逻辑沿用 v2） ══════════════ */

  /** 取最近 N 天序列（缺失日补 0，不跳格 —— 跳格会让"连续下降"看不出来） */
  function seriesOf(hist, days, field) {
    var map = {}
    ;(hist || []).forEach(function (x) { map[x.day] = num(x[field]) })
    var today = dkey()
    var out = []
    for (var i = days - 1; i >= 0; i--) {
      var k = shiftDay(today, -i)
      out.push({ day: k, v: map[k] || 0, has: Object.prototype.hasOwnProperty.call(map, k) })
    }
    return out
  }
  function statsOf(series) {
    var vals = (series || []).map(function (x) { return x.v })
    var n = vals.length || 1
    var sum = vals.reduce(function (a, b) { return a + b }, 0)
    var avg = sum / n
    var max = Math.max.apply(null, vals.concat([0]))
    var half = Math.floor(vals.length / 2)
    var head = vals.slice(0, half), tail = vals.slice(half)
    var avgOf = function (a) { return a.length ? a.reduce(function (x, y) { return x + y }, 0) / a.length : 0 }
    var delta = avgOf(tail) - avgOf(head)
    return { sum: sum, avg: avg, max: max, min: Math.min.apply(null, vals.concat([0])), delta: delta,
      trend: Math.abs(delta) < 0.05 ? 'flat' : (delta > 0 ? 'up' : 'down') }
  }

  /** 从快照 + 历史生成**有依据的**判断，每条必须带证据数字，不写"加油"这种空话 */
  function insightsOf(d, hist, ctx) {
    var out = []
    var cfg = cfgGet(ctx)
    var h7 = statsOf(seriesOf(hist, 7, 'hours'))
    var h14 = statsOf(seriesOf(hist, 14, 'hours'))
    var prev7 = Math.max(0, h14.avg * 2 - h7.avg)
    if (hist.length >= 3) {
      if (h7.trend === 'down' && h7.avg < h14.avg) {
        out.push({ level: 'warn', title: '专注时长在往下走',
          body: '近 7 天日均 ' + fmtH(h7.avg) + '，前一段 ' + fmtH(prev7)
            + '。先看是不是某个固定时段被占掉了，而不是笼统地"多学一点"。' })
      } else if (h7.trend === 'up') {
        out.push({ level: 'good', title: '专注在回升',
          body: '近 7 天日均 ' + fmtH(h7.avg) + '，比前一段多 ' + fmtH(Math.abs(h7.delta)) + '。保持当前时段安排。' })
      }
    }
    if (d.hours < cfg.warnLowHours && d.tasks > 0) {
      out.push({ level: 'warn', title: '今天还没有学习时长记录',
        body: '当前记录 ' + fmtH(d.hours) + '。数据来自专注页；如果刚做完一轮但这里没变，先确认那轮是否真的计入了 studyHours。' })
    }
    if (d.due >= 5) {
      out.push({ level: 'warn', title: '错题待回顾已经堆起来了',
        body: d.due + ' 道还没标"已回顾"。按最早那道先清，比一次翻完更抗遗忘。' })
    }
    if (d.photoDue > 0) {
      out.push({ level: 'info', title: '拍题复习计划有未完成的节点',
        body: '约 ' + d.photoDue + ' 道还有 D1/3/7/15 没打勾（粗筛口径，精确值以拍题页为准）。' })
    }
    if (d.tasks && d.rate < 40) {
      out.push({ level: 'info', title: '任务完成率偏低',
        body: d.done + '/' + d.tasks + '（' + d.rate + '%）。更像任务粒度太大，而不是执行力问题 —— 试试把最大的那条拆成两步。' })
    }
    if (d.streak >= 7) {
      out.push({ level: 'good', title: '连续打卡 ' + d.streak + ' 天',
        body: '习惯已经立住了。这个阶段更该盯"学什么"，而不是"学没学"。' })
    }
    if (!out.length) {
      out.push({ level: 'info', title: '数据还不足以给出判断',
        body: '插件每天只记一条快照。' + Math.max(0, 3 - hist.length) + ' 天后就能看出趋势，在那之前这里不编结论。' })
    }
    return out.slice(0, 6)
  }

  /** 待办：统一的 {kind,title,detail,score,act} 形状，按"最该先做"排序 */
  function todosOf(d) {
    var out = []
    if (d.due > 0) out.push({ kind: 'due', title: '清错题待回顾', detail: d.due + ' 道未标已回顾', score: 100, act: 'go-mistakes' })
    if (d.photoDue > 0) out.push({ kind: 'photo', title: '拍题复习节点', detail: '约 ' + d.photoDue + ' 道未完成', score: 90, act: 'go-photo' })
    var leftTasks = Math.max(0, d.tasks - d.done)
    if (leftTasks > 0) out.push({ kind: 'task', title: '推进未完成任务', detail: leftTasks + ' 项待办', score: 80, act: 'go-tasks' })
    if (d.hours < 1.5) out.push({ kind: 'focus', title: '补一轮专注', detail: '今日 ' + fmtH(d.hours), score: 60, act: 'go-focus' })
    if (d.left > 0 && d.left <= 30) out.push({ kind: 'exam', title: '距初试 ' + d.left + ' 天', detail: '进入冲刺窗口', score: 70, act: '' })
    return out.sort(function (a, b) { return b.score - a.score }).slice(0, MAX_TODO)
  }

  /* ══════════════ 4. 实体层 A：目标（goals） ══════════════ */

  var METRICS = {
    hours: { k: 'hours', t: '专注时长', u: '小时', def: 10, hint: '按快照里 studyHours 的增量算，不是猜测' },
    tasks: { k: 'tasks', t: '完成任务', u: '项', def: 5, hint: '按快照里 tasks.done 的增量算（含被删任务，掉数会扣回）' },
    mistakes: { k: 'mistakes', t: '清理错题', u: '道', def: 10, hint: '按待回顾题数的减少量算：清掉多少道就记多少' },
    custom: { k: 'custom', t: '自定义', u: '', def: 10, hint: '自己登记数值（如"精读 3 篇"），进度不参与快照计算' }
  }
  var PERIODS = {
    week: { k: 'week', t: '本周（周一至周日）' },
    month: { k: 'month', t: '本月（1 号至月末）' },
    custom: { k: 'custom', t: '自定义区间' }
  }
  var GSTATUS = {
    active: { t: '进行中' }, done: { t: '已达成' }, archived: { t: '已归档' }
  }

  function normGoal(x) {
    if (!x || typeof x !== 'object') return null
    var metric = METRICS[String(x.metric)] ? String(x.metric) : 'hours'
    var period = PERIODS[String(x.period)] ? String(x.period) : 'week'
    var status = GSTATUS[String(x.status)] ? String(x.status) : 'active'
    var startDay = isDay(x.startDay) ? String(x.startDay) : dkey()
    var endDay = isDay(x.endDay) ? String(x.endDay) : (period === 'month' ? monthRange(startDay).end : weekRange(startDay).end)
    if (endDay < startDay) endDay = startDay
    var g = {
      id: x.id ? String(x.id) : uid('g_'),
      title: trunc(flat(x.title), 60) || '未命名目标',
      metric: metric,
      target: Math.max(0, num(x.target, METRICS[metric].def)),
      period: period,
      startDay: startDay,
      endDay: endDay,
      status: status,
      note: String(x.note == null ? '' : x.note).slice(0, 300),
      progress: Math.max(0, num(x.progress, 0)),
      createdAt: num(x.createdAt, Date.now()),
      updatedAt: num(x.updatedAt, Date.now())
    }
    if (x.doneAt) g.doneAt = num(x.doneAt)
    return g
  }

  function goalsGet(ctx) {
    var arr = dGet(ctx, K_GOALS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    var seen = {}
    arr.forEach(function (x) {
      var g = normGoal(x)
      if (!g || seen[g.id]) return
      seen[g.id] = 1
      out.push(g)
    })
    out.sort(function (a, b) { return b.createdAt - a.createdAt })
    return out.slice(0, MAX_GOALS)
  }
  function goalsSave(ctx, arr) {
    var out = (arr || []).slice(0, MAX_GOALS)
    dSet(ctx, K_GOALS, out)
    return out
  }
  function findGoal(ctx, id) {
    var hit = null
    goalsGet(ctx).forEach(function (g) { if (g.id === String(id)) hit = g })
    return hit
  }
  function periodRange(period, day) {
    if (period === 'month') return monthRange(day)
    if (period === 'custom') return { start: isDay(day) ? day : dkey(), end: shiftDay(isDay(day) ? day : dkey(), 6) }
    return weekRange(day)
  }
  function fmtMetric(metric, v) {
    var m = METRICS[metric] || METRICS.hours
    if (metric === 'hours') return fmtH(v)
    return (Math.round(num(v) * 10) / 10) + (m.u ? ' ' + m.u : '')
  }

  /**
   * 目标进度 —— 唯一算进度的地方。
   * 口径：快照里 hours / done / due 都是**累计值**，所以窗口内的"做了多少"只能是差值：
   *   · 窗口前有快照 → 用「窗口前最后一条」当基线；
   *   · 窗口前没有   → 退而用「窗口内第一条」当基线（首日增量会丢，界面上明说）。
   * 少于两条可用快照就不算 —— 一个数都没有时给 0% 是编造，不是洞察。
   */
  function goalProgress(g, hist) {
    var today = dkey()
    var total = Math.max(1, dayDiff(g.startDay, g.endDay) + 1)
    var elapsed = clamp(dayDiff(g.startDay, today) + 1, 0, total)
    var p = {
      value: 0, pct: 0, expect: 0, judge: 'unknown', insuff: false,
      basis: '', records: 0, from: null, to: null, raw: 0, target: Math.max(0, num(g.target))
    }
    p.expect = g.status === 'done' ? 100 : Math.round(elapsed / total * 100)

    if (g.metric === 'custom') {
      p.value = Math.max(0, num(g.progress, 0))
      p.raw = p.value
      p.records = 1
      p.basis = '手动登记：' + fmtMetric(g.metric, p.value) + ' / ' + fmtMetric(g.metric, g.target)
    } else {
      var field = g.metric === 'tasks' ? 'done' : (g.metric === 'mistakes' ? 'due' : 'hours')
      var inside = []
      var before = null
      var last = null
      ;(hist || []).forEach(function (h) {
        if (h.day >= g.startDay && h.day <= g.endDay) inside.push(h)
        if (h.day < g.startDay) { if (!before || h.day > before.day) before = h }
        if (h.day <= g.endDay) { if (!last || h.day > last.day) last = h }
      })
      p.records = inside.length
      var usable = (before && last && before.day !== last.day) || inside.length >= 2
      if (!usable) {
        p.insuff = true
        p.basis = '窗口内可用快照 ' + inside.length + ' 条'
          + (before ? '（窗口前 1 条）' : '')
          + '，少于 2 条就算不出增量。插件每天最多记一条，再等一两天；在那之前不显示百分比。'
        p.judge = 'unknown'
        return p
      }
      var base = before ? before : inside[0]
      var raw
      if (g.metric === 'mistakes') {
        raw = num(base.due) - num(last.due)
        p.basis = '待回顾 ' + num(base.due) + ' → ' + num(last.due) + ' 道'
      } else if (g.metric === 'tasks') {
        raw = num(last.done) - num(base.done)
        p.basis = '完成任务 ' + num(base.done) + ' → ' + num(last.done) + ' 项'
      } else {
        raw = num(last.hours) - num(base.hours)
        p.basis = '累计时长 ' + fmtH(base.hours) + ' → ' + fmtH(last.hours)
      }
      if (!before) p.basis += '（窗口前没有快照，按窗口内首条起算，首日增量不计）'
      p.basis += ' · ' + inside.length + ' 条窗口快照'
      p.raw = raw
      p.from = num(base[field])
      p.to = num(last[field])
      p.value = raw > 0 ? raw : 0
    }

    p.pct = p.target > 0 ? Math.round(p.value / p.target * 100) : 0
    if (g.target > 0 && p.value >= g.target) p.judge = 'done'
    else if (g.status === 'archived') p.judge = 'archived'
    else if (today < g.startDay) p.judge = 'pending'
    else if (p.pct >= p.expect + 12) p.judge = 'ahead'
    else if (p.pct < p.expect - 12) p.judge = 'behind'
    else p.judge = 'ontrack'
    if (g.status === 'done') p.judge = 'done'
    return p
  }

  function progressAll(S) {
    if (!S.gprog) S.gprog = {}
    S.goals.forEach(function (g) { S.gprog[g.id] = goalProgress(g, S.hist) })
    return S.gprog
  }

  /**
   * 自动结算：只改状态、不改内容，且**只在能验证时**判达成。
   * 周期已过但快照不足的，一律归档为"未达成"（周期结束了这件事本身是确定的），
   * 但进度条仍显示"数据不足"，不硬编一个 0%。
   */
  function autoSettle(ctx) {
    var hist = historyGet(ctx)
    var goals = goalsGet(ctx)
    var today = dkey()
    var doneN = 0, archN = 0, changed = false
    goals.forEach(function (g) {
      if (g.status !== 'active') return
      var p = goalProgress(g, hist)
      var over = g.endDay < today
      if (!over && (p.insuff || !(g.target > 0) || p.value < g.target)) return
      if (!over && p.value >= g.target) {
        g.status = 'done'; g.doneAt = Date.now(); g.updatedAt = Date.now(); doneN++; changed = true
        return
      }
      if (over) {
        if (!p.insuff && g.target > 0 && p.value >= g.target) {
          g.status = 'done'; g.doneAt = Date.now(); doneN++
        } else {
          g.status = 'archived'; archN++
        }
        g.updatedAt = Date.now()
        changed = true
      }
    })
    if (changed) goalsSave(ctx, goals)
    return { done: doneN, archived: archN, changed: changed }
  }

  /* ══════════════ 5. 实体层 B：周报档案（reviews） ══════════════ */

  function asLines(v, max) {
    var arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/\n+/)
    return arr.map(flat).filter(function (x) { return !!x }).slice(0, max || 6)
  }
  function normReview(x) {
    if (!x || typeof x !== 'object') return null
    var at = num(x.at, 0) || Date.now()
    var wk = String(x.weekKey || '')
    if (!/^\d{4}-W\d{2}$/.test(wk)) wk = weekKeyOf(dkey(at))
    return {
      id: x.id ? String(x.id) : uid('r_'),
      at: at,
      weekKey: wk,
      verdict: trunc(flat(x.verdict), 200),
      trend: String(x.trend == null ? '' : x.trend).slice(0, 800),
      causes: asLines(x.causes, 6),
      actions: asLines(x.actions, 6),
      source: String(x.source) === 'manual' ? 'manual' : 'ai',
      pinned: !!x.pinned,
      updatedAt: num(x.updatedAt, at)
    }
  }
  function reviewsGet(ctx) {
    var arr = dGet(ctx, K_REVIEWS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    var seen = {}
    arr.forEach(function (x) {
      var r = normReview(x)
      if (!r || seen[r.id]) return
      seen[r.id] = 1
      out.push(r)
    })
    out.sort(function (a, b) { return b.at - a.at })
    return out.slice(0, MAX_REVIEWS)
  }
  function reviewsSave(ctx, arr) {
    var out = (arr || []).slice(0, MAX_REVIEWS)
    dSet(ctx, K_REVIEWS, out)
    return out
  }
  function findReview(ctx, id) {
    var hit = null
    reviewsGet(ctx).forEach(function (r) { if (r.id === String(id)) hit = r })
    return hit
  }
  function reviewMD(r) {
    var L = []
    L.push('## ' + r.weekKey + ' 周报（' + (r.source === 'ai' ? 'AI 生成' : '手写') + '）')
    L.push('')
    L.push('- 记录时间：' + new Date(r.at).toLocaleString())
    L.push('')
    L.push('**结论**：' + (r.verdict || '（未填）'))
    L.push('')
    if (r.trend) { L.push('**趋势**：'); L.push(''); L.push(r.trend); L.push('') }
    if (r.causes.length) {
      L.push('**可能的原因**')
      L.push('')
      r.causes.forEach(function (x, i) { L.push((i + 1) + '. ' + x) })
      L.push('')
    }
    if (r.actions.length) {
      L.push('**接下来做的**')
      L.push('')
      r.actions.forEach(function (x, i) { L.push((i + 1) + '. ' + x) })
      L.push('')
    }
    return L.join('\n')
  }

  /* ══════════════ 6. 实体层 C：观察笔记（marks） ══════════════ */

  function normMark(x) {
    if (!x || typeof x !== 'object') return null
    var text = String(x.text == null ? '' : x.text).trim()
    if (!text) return null
    var tags = asLines(x.tags, 6)
      .join(',')
      .split(/[,，、\s]+/)
      .map(flat)
      .filter(function (t) { return !!t })
      .slice(0, 6)
    return {
      id: x.id ? String(x.id) : uid('m_'),
      day: isDay(x.day) ? String(x.day) : dkey(num(x.createdAt, Date.now())),
      text: text.slice(0, 600),
      tags: tags,
      createdAt: num(x.createdAt, Date.now())
    }
  }
  function marksGet(ctx) {
    var arr = dGet(ctx, K_MARKS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    var seen = {}
    arr.forEach(function (x) {
      var m = normMark(x)
      if (!m || seen[m.id]) return
      seen[m.id] = 1
      out.push(m)
    })
    out.sort(function (a, b) {
      if (a.day !== b.day) return String(b.day).localeCompare(String(a.day))
      return b.createdAt - a.createdAt
    })
    return out.slice(0, MAX_MARKS)
  }
  function marksSave(ctx, arr) {
    var out = (arr || []).slice(0, MAX_MARKS)
    dSet(ctx, K_MARKS, out)
    return out
  }
  function findMark(ctx, id) {
    var hit = null
    marksGet(ctx).forEach(function (m) { if (m.id === String(id)) hit = m })
    return hit
  }
  function allTags(marks) {
    var map = {}
    ;(marks || []).forEach(function (m) {
      m.tags.forEach(function (t) { map[t] = num(map[t]) + 1 })
    })
    return Object.keys(map).sort(function (a, b) { return map[b] - map[a] || String(a).localeCompare(String(b)) })
  }

  /* ══════════════ 7. 草稿 / 撤销 ══════════════ */

  /* 草稿和撤销都是**本机临时状态**，不是业务实体：优先放 ctx.keep（localStorage），
   * 不走 Store —— 否则每敲一个字都要写一次 cloud-synced 的 pluginData，同步队列会被打字撑满。
   * 宿主没有 keep（或 keep 超额抛错）时才退回 ctx.data，功能不因此消失。 */
  function hasKeep(ctx) {
    try { return !!(ctx && ctx.keep && typeof ctx.keep.get === 'function' && typeof ctx.keep.set === 'function') } catch (e) { return false }
  }
  function localGet(ctx, key) {
    try { if (hasKeep(ctx)) return ctx.keep.get(key, null) } catch (e) { }
    return dGet(ctx, key, null)
  }
  function localSet(ctx, key, val) {
    try { if (hasKeep(ctx)) { ctx.keep.set(key, val); return val } } catch (e) { /* 超额/被禁 → 退 Store */ }
    dSet(ctx, key, val)
    return val
  }
  function draftAll(ctx) {
    var d = localGet(ctx, K_DRAFT)
    return (d && typeof d === 'object' && !Array.isArray(d)) ? d : {}
  }
  function saveDraftAll(ctx, obj) { localSet(ctx, K_DRAFT, obj || {}) }
  /** 旧版把草稿写进过 ctx.data，这里读不到时清掉那份残留，避免两处各存一半 */
  function cleanupLegacyDraft(ctx) {
    if (hasKeep(ctx) && dGet(ctx, K_DRAFT, null) != null) dSet(ctx, K_DRAFT, null)
    if (hasKeep(ctx) && dGet(ctx, K_UNDO, null) != null) dSet(ctx, K_UNDO, null)
  }
  function undoGet(ctx) {
    var u = localGet(ctx, K_UNDO)
    if (!u || !u.kind || !Array.isArray(u.items) || !u.items.length) return null
    return u
  }
  function undoSet(ctx, kind, items, label) {
    localSet(ctx, K_UNDO, { kind: kind, items: items, label: String(label || ''), at: Date.now() })
  }
  function undoClear(ctx) { localSet(ctx, K_UNDO, null) }
  function undoApply(ctx) {
    var u = undoGet(ctx)
    if (!u) return 0
    var n = 0
    if (u.kind === 'goal') {
      var gs = goalsGet(ctx)
      u.items.forEach(function (raw) {
        var g = normGoal(raw)
        if (!g) return
        var hit = -1
        gs.forEach(function (x, i) { if (x.id === g.id) hit = i })
        if (hit >= 0) gs[hit] = g; else gs.unshift(g)
        n++
      })
      goalsSave(ctx, gs)
    } else if (u.kind === 'review') {
      var rs = reviewsGet(ctx)
      u.items.forEach(function (raw) {
        var r = normReview(raw)
        if (!r) return
        var hit = -1
        rs.forEach(function (x, i) { if (x.id === r.id) hit = i })
        if (hit >= 0) rs[hit] = r; else rs.unshift(r)
        n++
      })
      reviewsSave(ctx, rs)
    } else if (u.kind === 'mark') {
      var ms = marksGet(ctx)
      u.items.forEach(function (raw) {
        var m = normMark(raw)
        if (!m) return
        var hit = -1
        ms.forEach(function (x, i) { if (x.id === m.id) hit = i })
        if (hit >= 0) ms[hit] = m; else ms.unshift(m)
        n++
      })
      marksSave(ctx, ms)
    }
    undoClear(ctx)
    return n
  }

  /* ══════════════ 8. 样式 ══════════════ */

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
    '.' + NS + 'kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:9px}',
    '.' + NS + 'kpi{border:1px solid var(--line);border-radius:11px;padding:11px 12px;background:var(--glass-bg);min-width:0}',
    '.' + NS + 'kpi b{display:block;font-size:19px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.' + NS + 'kpi span{font-size:11px;color:var(--text-secondary)}',
    '.' + NS + 'kpi i{font-style:normal;font-size:10px;margin-left:4px;color:var(--text-secondary)}',
    '.' + NS + 'card{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--glass-bg)}',
    '.' + NS + 'card h4{margin:0 0 10px;font-size:13.5px;display:flex;align-items:center;gap:7px}',
    '.' + NS + 'card-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap}',
    '.' + NS + 'card-hd h4{margin:0}',
    '.' + NS + 'grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
    '.' + NS + 'bars{display:flex;align-items:flex-end;gap:7px;height:112px;padding:8px 2px 22px;position:relative}',
    '.' + NS + 'bars i{flex:1;min-width:12px;border-radius:5px 5px 0 0;background:linear-gradient(180deg,var(--accent-text),var(--blue));opacity:.85;position:relative;transition:height .3s ease}',
    '.' + NS + 'bars i.empty{background:var(--line);opacity:.5}',
    '.' + NS + 'bars i:hover{opacity:1}',
    '.' + NS + 'bars i span{position:absolute;bottom:-19px;left:-4px;right:-4px;text-align:center;font-size:9.5px;color:var(--text-secondary);white-space:nowrap}',
    '.' + NS + 'note{display:flex;gap:9px;padding:9px 11px;border-radius:10px;margin-bottom:8px;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.7}',
    '.' + NS + 'note:last-child{margin-bottom:0}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue)}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;padding:8px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'row:last-child{border-bottom:0}',
    '.' + NS + 'row span{color:var(--text-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.' + NS + 'row b{white-space:nowrap}',
    '.' + NS + 'g{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center}',
    '.' + NS + 'g div{border-radius:9px;padding:8px 4px;background:var(--glass-bg);border:1px solid var(--line)}',
    '.' + NS + 'g b{display:block;font-size:15px}',
    '.' + NS + 'g span{font-size:10.5px;color:var(--text-secondary)}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line);vertical-align:top}',
    '.' + NS + 'table tr:last-child td{border-bottom:0}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.85;padding:14px 12px;text-align:center;border:1px dashed var(--line);border-radius:10px}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s;white-space:nowrap}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn:disabled{opacity:.55;cursor:not-allowed}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.pri:hover{color:var(--btn-text,#fff);opacity:.9}',
    '.' + NS + 'btn.dan:hover{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'btn.sm{padding:3px 8px;font-size:11px}',
    '.' + NS + 'field{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px}',
    '.' + NS + 'field:last-child{border-bottom:0}',
    '.' + NS + 'field label{color:var(--text-secondary)}',
    '.' + NS + 'field select,.' + NS + 'field input{border:1px solid var(--line);border-radius:8px;background:var(--bg-muted,var(--glass-bg));color:var(--text-primary);padding:5px 9px;font-size:12px}',
    '.' + NS + 'ic{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '.' + NS + 'spark{display:flex;align-items:flex-end;gap:3px;height:30px;margin-top:7px}',
    '.' + NS + 'spark i{flex:1;background:var(--accent-text);opacity:.7;border-radius:2px 2px 0 0;min-height:2px}',
    '.' + NS + 'prog{height:8px;border-radius:99px;background:var(--line);overflow:hidden;margin:6px 0 2px;position:relative}',
    '.' + NS + 'prog i{display:block;height:100%;border-radius:99px;background:var(--accent-text);transition:width .3s ease}',
    '.' + NS + 'prog i.ok{background:var(--ok,#2e9e5b)}',
    '.' + NS + 'prog i.bad{background:var(--danger,#d9534f)}',
    '.' + NS + 'prog u{position:absolute;top:0;bottom:0;width:2px;background:var(--text-primary);opacity:.45;text-decoration:none}',
    /* 目标卡 */
    '.' + NS + 'gcard{border:1px solid var(--line);border-radius:11px;padding:11px 13px;background:var(--glass-bg);margin-bottom:9px}',
    '.' + NS + 'gcard:last-child{margin-bottom:0}',
    '.' + NS + 'gtop{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}',
    '.' + NS + 'gttl{font-size:13px;font-weight:600;line-height:1.5;min-width:0;word-break:break-word}',
    '.' + NS + 'ga{display:flex;gap:5px;flex-wrap:wrap}',
    '.' + NS + 'gmeta{font-size:11px;color:var(--text-secondary);margin-top:3px;line-height:1.7}',
    '.' + NS + 'gline{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;margin-top:5px;flex-wrap:wrap}',
    '.' + NS + 'gline b{font-size:12px}',
    '.' + NS + 'gbasis{font-size:10.5px;color:var(--text-secondary);margin-top:3px;line-height:1.65}',
    '.' + NS + 'gnote{font-size:11.5px;margin-top:5px;padding:5px 8px;border-left:2px solid var(--line);color:var(--text-secondary);line-height:1.7;word-break:break-word}',
    '.' + NS + 'tag{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:10.5px;color:var(--text-secondary);margin-right:4px;line-height:1.6}',
    '.' + NS + 'tag.ok{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
    '.' + NS + 'tag.good{border-color:var(--blue);color:var(--blue)}',
    '.' + NS + 'tag.bad{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'tag.na{opacity:.8}',
    '.' + NS + 'tag.off{opacity:.65}',
    'button.' + NS + 'tag{background:transparent;cursor:pointer}',
    'button.' + NS + 'tag.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff);opacity:1}',
    '.' + NS + 'tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:2px}',
    /* 表单 */
    '.' + NS + 'form{display:flex;flex-direction:column;gap:9px}',
    '.' + NS + 'frow{display:flex;gap:9px;flex-wrap:wrap}',
    '.' + NS + 'fcol{display:flex;flex-direction:column;gap:4px;min-width:120px;flex:1}',
    '.' + NS + 'lbl{font-size:11px;color:var(--text-secondary)}',
    '.' + NS + 'inp,.' + NS + 'ta{border:1px solid var(--line);border-radius:8px;background:var(--bg-muted,var(--glass-bg));color:var(--text-primary);padding:7px 9px;font-size:12px;font-family:inherit;width:100%;box-sizing:border-box}',
    '.' + NS + 'ta{resize:vertical;min-height:64px;line-height:1.7}',
    '.' + NS + 'inp:focus,.' + NS + 'ta:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'hint{font-size:10.5px;color:var(--text-secondary);line-height:1.65}',
    '.' + NS + 'err{font-size:11.5px;color:var(--danger,#d9534f);line-height:1.7}',
    /* 时间线 */
    '.' + NS + 'tl{display:flex;flex-direction:column;gap:0}',
    '.' + NS + 'tl-day{font-size:11px;color:var(--text-secondary);margin:10px 0 5px;display:flex;align-items:center;gap:6px}',
    '.' + NS + 'tl-day:first-child{margin-top:0}',
    '.' + NS + 'tl-day:after{content:"";flex:1;height:1px;background:var(--line)}',
    '.' + NS + 'tli{display:flex;gap:9px;padding:8px 0 8px 2px;border-left:2px solid var(--line);padding-left:11px;margin-left:3px;position:relative}',
    '.' + NS + 'tli:before{content:"";position:absolute;left:-5px;top:14px;width:8px;height:8px;border-radius:50%;background:var(--accent-text);opacity:.75}',
    '.' + NS + 'tlb{min-width:0;flex:1}',
    '.' + NS + 'tlt{font-size:12px;line-height:1.75;white-space:pre-wrap;word-break:break-word}',
    '.' + NS + 'tlf{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px;font-size:10.5px;color:var(--text-secondary)}',
    /* 对比 */
    '.' + NS + 'diff{display:grid;grid-template-columns:1fr 1fr;gap:10px}',
    '.' + NS + 'dcol{border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--glass-bg);min-width:0}',
    '.' + NS + 'dcol h5{margin:0 0 6px;font-size:11.5px;color:var(--text-secondary);font-weight:500}',
    '.' + NS + 'dline{font-size:11.5px;line-height:1.7;padding:2px 0 2px 13px;position:relative;word-break:break-word}',
    '.' + NS + 'dline:before{position:absolute;left:0;top:2px;font-size:10px}',
    '.' + NS + 'dline.add:before{content:"+";color:var(--ok,#2e9e5b)}',
    '.' + NS + 'dline.rem:before{content:"-";color:var(--danger,#d9534f)}',
    '.' + NS + 'dline.same:before{content:"=";color:var(--text-secondary);opacity:.6}',
    '.' + NS + 'dline.same{color:var(--text-secondary)}',
    '.' + NS + 'dsec{margin-top:12px}',
    '.' + NS + 'dsec h5{margin:0 0 6px;font-size:12px;display:flex;align-items:center;gap:6px}',
    /* 分页 / 撤销 / 导入 */
    '.' + NS + 'pagi{display:flex;align-items:center;gap:6px;justify-content:flex-end;margin-top:9px;font-size:11px;color:var(--text-secondary)}',
    '.' + NS + 'undobar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 11px;border-radius:10px;border:1px dashed var(--accent-text);font-size:11.5px;background:var(--glass-bg)}',
    '.' + NS + 'mini{font-size:10.5px;color:var(--text-secondary);line-height:1.7}',
    '.' + NS + 'pb{display:flex;align-items:center;gap:8px;font-size:11.5px;padding:6px 0}',
    '.' + NS + 'pb b{min-width:26px;text-align:right;font-size:11.5px}',
    '.' + NS + 'pbt{flex:1;min-width:0}',
    '.' + NS + 'sep{height:1px;background:var(--line);margin:12px 0;opacity:.7}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}.' + NS + 'grid2{grid-template-columns:1fr}.' + NS + 'diff{grid-template-columns:1fr}}',
    'html[data-theme="night"] .' + NS + 'bars i{opacity:.72}',
    'html[data-theme="night"] .' + NS + 'note.good{border-left-color:#6ddc9a}'
  ].join('\n')

  function style(ctx) {
    try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { }
  }

  /* ══════════════ 9. 视图零件 ══════════════ */

  function barChart(series, field) {
    if (!series.length) return '<div class="' + NS + 'empty">还没有快照数据。插件每天自动记一条，明天这里就有第一根柱。</div>'
    var vals = series.map(function (x) { return x.v })
    var max = Math.max.apply(null, vals.concat([0.01]))
    return '<div class="' + NS + 'bars">' + series.map(function (x) {
      var h = Math.max(3, Math.round(x.v / max * 78))
      return '<i class="' + (x.has ? '' : 'empty') + '" style="height:' + h + 'px" title="'
        + esc(x.day + ' · ' + (field === 'hours' ? fmtH(x.v) : x.v))
        + '"><span>' + esc(String(x.day).slice(5)) + '</span></i>'
    }).join('') + '</div>'
  }

  function judgeMeta(g, p) {
    if (g.status === 'done') return { cls: 'ok', t: '已达成', d: '已达成并留在档案里，随时可回看当时的数字。' }
    if (g.status === 'archived') {
      return { cls: 'off', t: '已归档', d: (g.target > 0 && p.value >= g.target) ? '周期结束时已达成。' : '周期结束，未达成。' }
    }
    if (p.insuff) return { cls: 'na', t: '数据不足', d: p.basis }
    if (p.judge === 'done') return { cls: 'ok', t: '已达成', d: '已达到目标值，可以点「归档」收进历史。' }
    if (p.judge === 'pending') return { cls: 'na', t: '未开始', d: '目标还没到起始日，进度从 ' + g.startDay + ' 开始算。' }
    if (p.judge === 'ahead') return { cls: 'good', t: '超前', d: '进度比时间快 ' + Math.round(p.pct - p.expect) + ' 个百分点（时间走了 ' + p.expect + '%）。' }
    if (p.judge === 'behind') return { cls: 'bad', t: '落后', d: '进度比时间慢 ' + Math.round(p.expect - p.pct) + ' 个百分点（时间已走 ' + p.expect + '%）。' }
    return { cls: 'good', t: '按计划', d: '进度 ' + p.pct + '% / 时间 ' + p.expect + '%，基本同步。' }
  }

  function progressBar(p, g) {
    var w = clamp(p.pct, 0, 100)
    var cls = g.status === 'done' || (g.target > 0 && p.value >= g.target) ? 'ok' : (p.judge === 'behind' ? 'bad' : '')
    return '<div class="' + NS + 'prog"><i class="' + cls + '" style="width:' + w + '%"></i>'
      + '<u style="left:' + clamp(p.expect, 0, 100) + '%" title="时间进度 ' + p.expect + '%"></u></div>'
  }

  function goalCardHTML(ctx, S, g) {
    var p = (S.gprog && S.gprog[g.id]) || goalProgress(g, S.hist)
    var jm = judgeMeta(g, p)
    var m = METRICS[g.metric] || METRICS.hours
    var out = []
    out.push('<div class="' + NS + 'gcard" data-id="' + esc(g.id) + '">')
    out.push('<div class="' + NS + 'gtop"><div class="' + NS + 'gttl">' + esc(g.title) + '</div>'
      + '<div class="' + NS + 'ga">'
      + '<button class="' + NS + 'btn sm" data-act="g-edit" data-id="' + esc(g.id) + '">编辑</button>'
      + (g.status === 'active' && (p.value >= g.target && g.target > 0)
        ? '<button class="' + NS + 'btn sm" data-act="g-done" data-id="' + esc(g.id) + '">标记达成</button>' : '')
      + (g.status !== 'archived'
        ? '<button class="' + NS + 'btn sm" data-act="g-arch" data-id="' + esc(g.id) + '">归档</button>'
        : '<button class="' + NS + 'btn sm" data-act="g-reopen" data-id="' + esc(g.id) + '">退回进行中</button>')
      + (g.status === 'done'
        ? '<button class="' + NS + 'btn sm" data-act="g-reopen" data-id="' + esc(g.id) + '">退回进行中</button>' : '')
      + '<button class="' + NS + 'btn sm dan" data-act="g-del" data-id="' + esc(g.id) + '" title="删除目标">' + I('cpTrash', '删除') + '</button>'
      + '</div></div>')
    out.push('<div class="' + NS + 'gmeta">' + esc(m.t) + ' · ' + esc(PERIODS[g.period].t)
      + ' · ' + esc(g.startDay) + ' → ' + esc(g.endDay)
      + (g.status === 'active'
        ? (dayDiff(dkey(), g.endDay) === 0 ? ' · 今天截止' : ' · 还剩 ' + dayDiff(dkey(), g.endDay) + ' 天')
        : '')
      + '</div>')
    out.push(progressBar(p, g))
    out.push('<div class="' + NS + 'gline"><b>' + esc(fmtMetric(g.metric, p.value)) + ' / ' + esc(fmtMetric(g.metric, g.target))
      + '（' + p.pct + '%）</b>'
      + '<span><span class="' + NS + 'tag ' + jm.cls + '">' + esc(jm.t) + '</span>'
      + '<span class="' + NS + 'mini">' + esc(jm.d) + '</span></span></div>')
    out.push('<div class="' + NS + 'gbasis">口径：' + esc(p.basis) + '</div>')
    if (g.metric === 'custom') {
      out.push('<div class="' + NS + 'pb" style="margin-top:6px"><span class="' + NS + 'mini">当前值</span>'
        + '<input class="' + NS + 'inp" type="number" min="0" step="1" style="width:86px" value="' + num(g.progress, 0) + '"'
        + ' data-act="g-progress" data-id="' + esc(g.id) + '" aria-label="登记当前进度">'
        + '<span class="' + NS + 'mini">改完自动保存</span></div>')
    }
    if (g.note) out.push('<div class="' + NS + 'gnote">' + esc(g.note) + '</div>')
    out.push('</div>')
    return out.join('')
  }

  function pagerHTML(S, total, key, page) {
    var size = PAGE_DEF[key] || 8
    var pages = Math.max(1, Math.ceil(total / size))
    if (pages <= 1) return ''
    return '<div class="' + NS + 'pagi"><span>共 ' + total + ' 条 · 第 ' + (page + 1) + '/' + pages + ' 页</span>'
      + '<button class="' + NS + 'btn sm" data-act="pg" data-v="' + key + ':' + (page - 1) + '"' + (page <= 0 ? ' disabled' : '') + '>上一页</button>'
      + '<button class="' + NS + 'btn sm" data-act="pg" data-v="' + key + ':' + (page + 1) + '"' + (page >= pages - 1 ? ' disabled' : '') + '>下一页</button>'
      + '</div>'
  }
  function pageSlice(list, S, key) {
    var size = PAGE_DEF[key] || 8
    var page = num(S['pg_' + key], 0)
    var pages = Math.max(1, Math.ceil(list.length / size))
    if (page > pages - 1) page = pages - 1
    if (page < 0) page = 0
    S['pg_' + key] = page
    return { items: list.slice(page * size, page * size + size), page: page, total: list.length }
  }

  /* ══════════════ 10. 视图：总览（档案首页） ══════════════ */

  function viewFile(ctx, S) {
    var d = S.snap
    var ps = progressAll(S)
    var active = S.goals.filter(function (g) { return g.status === 'active' })
    var out = []

    active.sort(function (a, b) {
      var pa = ps[a.id] || {}, pb = ps[b.id] || {}
      var ra = pa.insuff ? 9 : (pa.expect > 0 ? pa.pct / pa.expect : 1)
      var rb = pb.insuff ? 9 : (pb.expect > 0 ? pb.pct / pb.expect : 1)
      if (ra !== rb) return ra - rb
      return String(a.endDay).localeCompare(String(b.endDay))
    })
    var avgPct = 0, nPct = 0
    active.forEach(function (g) {
      var p = ps[g.id]
      if (p && !p.insuff && p.target > 0) { avgPct += Math.min(100, p.pct); nPct++ }
    })
    var pin = null
    S.reviews.forEach(function (r) { if (r.pinned && !pin) pin = r })
    var lastRev = pin || S.reviews[0] || null
    var recent = S.marks.slice().sort(function (a, b) { return b.createdAt - a.createdAt }).slice(0, 3)

    out.push('<div class="' + NS + 'hero"><h3>' + I('target', '档') + ' 学习档案</h3>'
      + '<p>目标、周报、观察笔记都存在这里（只存本机）。目标进度由每天一条的快照算，不靠手填；'
      + '当前值仍然现读站内数据，插件不另算一份。'
      + '距初试 <b>' + d.left + '</b> 天 · 连续打卡 <b>' + d.streak + '</b> 天 · 快照 <b>' + S.hist.length + '</b> 条。</p></div>')

    out.push('<div class="' + NS + 'kpis">')
    ;[['进行中目标', String(active.length), active.length ? '' : '去定一个'],
      ['平均达成', nPct ? Math.round(avgPct / nPct) + '%' : '—', nPct ? nPct + ' 个可算' : '数据不足'],
      ['周报档案', String(S.reviews.length), pin ? '置顶 1 份' : ''],
      ['观察笔记', String(S.marks.length), ''],
      ['历史快照', String(S.hist.length), '每天 1 条']].forEach(function (x) {
        out.push('<div class="' + NS + 'kpi"><b>' + esc(x[1]) + '</b><span>' + esc(x[0])
          + (x[2] ? '<i>' + esc(x[2]) + '</i>' : '') + '</span></div>')
      })
    out.push('</div>')

    out.push('<div class="' + NS + 'grid2">')
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>目标进度</h4>'
      + '<button class="' + NS + 'btn sm" data-act="g-new">' + I('cpPlus', '+') + ' 新建</button></div>')
    if (!active.length) {
      out.push('<div class="' + NS + 'empty">档案里还没有进行中的目标。<br>'
        + '目标不是考核表 —— 先定一个两周内做得到的，比如「本周专注 10 小时」。'
        + '达成与否由快照算，你不用自己填数。</div>')
    } else {
      active.slice(0, 3).forEach(function (g) {
        var p = ps[g.id]
        var jm = judgeMeta(g, p)
        out.push('<div style="padding:7px 0;border-bottom:1px dashed var(--line)">'
          + '<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px">'
          + '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(g.title) + '</span>'
          + '<b style="white-space:nowrap">' + esc(fmtMetric(g.metric, p.value)) + '/' + esc(fmtMetric(g.metric, g.target)) + '</b></div>'
          + progressBar(p, g)
          + '<div class="' + NS + 'mini">' + esc(jm.t) + ' · ' + esc(p.basis) + '</div>'
          + '</div>')
      })
      if (active.length > 3) out.push('<div class="' + NS + 'mini" style="margin-top:7px">还有 ' + (active.length - 3) + ' 个在「目标」页。</div>')
    }
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>最近周报</h4>'
      + '<button class="' + NS + 'btn sm" data-act="tab" data-v="reviews">去档案</button></div>')
    if (!lastRev) {
      out.push('<div class="' + NS + 'empty">还没有周报。可以让 AI 读快照写一份，也可以自己手写 ——'
        + '两份都存进档案后能并排对比"这周和上周到底哪里变了"。</div>')
    } else {
      out.push('<div style="font-size:12px;line-height:1.75">'
        + '<div class="' + NS + 'mini">' + esc(lastRev.weekKey) + ' · ' + esc(new Date(lastRev.at).toLocaleDateString())
        + ' · ' + (lastRev.source === 'ai' ? 'AI 生成' : '手写') + (lastRev.pinned ? ' · 已置顶' : '') + '</div>'
        + '<div style="margin-top:4px;font-weight:600;word-break:break-word">' + esc(lastRev.verdict || '（没写结论）') + '</div>'
        + (lastRev.trend ? '<div class="' + NS + 'mini" style="margin-top:4px">' + esc(trunc(lastRev.trend, 110)) + '</div>' : '')
        + (lastRev.actions.length ? '<div style="margin-top:6px">' + lastRev.actions.slice(0, 2).map(function (a, i) {
          return '<div class="' + NS + 'mini">' + (i + 1) + '. ' + esc(trunc(a, 60)) + '</div>'
        }).join('') + '</div>' : '')
        + '</div>')
    }
    out.push('</section>')
    out.push('</div>')

    out.push('<div class="' + NS + 'grid2">')
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>最近的观察</h4>'
      + '<button class="' + NS + 'btn sm" data-act="tab" data-v="marks">去记一条</button></div>')
    if (!recent.length) {
      out.push('<div class="' + NS + 'empty">还没有观察笔记。它记的不是"学了多久"，而是"今天发现了什么" ——'
        + '比如"立体几何辅助线先找垂足"、"阅读错在推断题而非细节题"。这类句子下周就忘，写下来才有用。</div>')
    } else {
      recent.forEach(function (m) {
        out.push('<div style="padding:6px 0;border-bottom:1px dashed var(--line)">'
          + '<div style="font-size:12px;line-height:1.7;word-break:break-word">' + esc(trunc(m.text, 90)) + '</div>'
          + '<div class="' + NS + 'mini" style="margin-top:3px">' + esc(m.day)
          + (m.tags.length ? ' · ' + esc(m.tags.join(' / ')) : '') + '</div></div>')
      })
    }
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '判') + ' 从数据里读出的判断</h4>'
      + S.insights.map(function (x) {
        return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>' + esc(x.body) + '</div></div>'
      }).join('') + '</section>')
    out.push('</div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>接下来最该做的</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn sm" data-act="record">记录此刻快照</button>'
      + '<button class="' + NS + 'btn sm" data-act="export-json">导出备份</button>'
      + '<button class="' + NS + 'btn sm" data-act="export-md">导出报告</button>'
      + '</span></div>'
      + (S.todos.length ? S.todos.slice(0, 5).map(function (t) {
        return '<div class="' + NS + 'row"><span>' + esc(t.title) + ' · ' + esc(t.detail) + '</span><b>' + t.score + '</b></div>'
      }).join('') : '<div class="' + NS + 'empty">当前没有待办。这不是"没数据"，是各页确实都清完了。</div>')
      + '</section>')
    return out.join('')
  }

  /* ══════════════ 11. 视图：目标（列表 + 编辑器） ══════════════ */

  function goalsFiltered(S) {
    var q = flat(S.gq).toLowerCase()
    var ps = progressAll(S)
    var list = S.goals.filter(function (g) {
      if (S.gstatus !== 'all' && g.status !== S.gstatus) return false
      if (S.gmetric && g.metric !== S.gmetric) return false
      if (q && (g.title + ' ' + g.note).toLowerCase().indexOf(q) < 0) return false
      return true
    })
    var sort = S.gsort || 'smart'
    list.sort(function (a, b) {
      var pa = ps[a.id] || {}, pb = ps[b.id] || {}
      if (sort === 'end') return String(a.endDay).localeCompare(String(b.endDay))
      if (sort === 'pct') return (pb.pct || 0) - (pa.pct || 0)
      if (sort === 'new') return b.updatedAt - a.updatedAt
      var oa = a.status === 'active' ? 0 : 1
      var ob = b.status === 'active' ? 0 : 1
      if (oa !== ob) return oa - ob
      var ra = pa.insuff ? 9 : (pa.expect > 0 ? pa.pct / pa.expect : 1)
      var rb = pb.insuff ? 9 : (pb.expect > 0 ? pb.pct / pb.expect : 1)
      if (ra !== rb) return ra - rb
      return String(a.endDay).localeCompare(String(b.endDay))
    })
    return list
  }

  function goalsListHTML(ctx, S) {
    var list = goalsFiltered(S)
    var pg = pageSlice(list, S, 'goals')
    var out = ['<div class="' + NS + 'card-hd" style="margin-bottom:8px">'
      + '<h4 style="margin:0">' + (S.gstatus === 'all' ? '全部目标' : GSTATUS[S.gstatus] ? GSTATUS[S.gstatus].t + '的目标' : '目标')
      + ' · ' + list.length + ' 个</h4>'
      + '<span class="' + NS + 'mini">进度条上的竖线＝时间进度</span></div>']
    if (!list.length) {
      out.push('<div class="' + NS + 'empty">'
        + (S.goals.length
          ? '当前筛选下没有目标。换个状态或清空搜索词看看。'
          : '还没有目标。点右上角「新建目标」：选一个指标（时长 / 任务 / 错题 / 自定义）、填个目标值、选周期即可。'
            + '进度会按快照自动算，达成或过期会自动结算进历史。')
        + '</div>')
    } else {
      pg.items.forEach(function (g) { out.push(goalCardHTML(ctx, S, g)) })
      out.push(pagerHTML(S, pg.total, 'goals', pg.page))
    }
    return out.join('')
  }

  function goalDraftFor(ctx, id) {
    var today = dkey()
    var g = id ? findGoal(ctx, id) : null
    if (g) {
      return {
        id: g.id, title: g.title, metric: g.metric, target: g.target, period: g.period,
        startDay: g.startDay, endDay: g.endDay, note: g.note, progress: g.progress
      }
    }
    var r = weekRange(today)
    return {
      id: '', title: '', metric: 'hours', target: METRICS.hours.def, period: 'week',
      startDay: r.start, endDay: r.end, note: '', progress: 0
    }
  }
  function goalFromDraft(d) {
    return normGoal({
      id: d.id || '', title: d.title, metric: d.metric, target: d.target, period: d.period,
      startDay: d.startDay, endDay: d.endDay, note: d.note, progress: d.progress,
      status: 'active'
    })
  }

  function goalPreviewHTML(S) {
    var d = S.goalEdit
    if (!d) return ''
    var g = goalFromDraft(d)
    var p = goalProgress(g, S.hist)
    var jm = judgeMeta(g, p)
    return '<div class="' + NS + 'card" style="background:transparent">'
      + '<h4 style="margin-bottom:6px">这份目标会怎么算</h4>'
      + '<div class="' + NS + 'gline"><b>' + esc(fmtMetric(g.metric, p.value)) + ' / ' + esc(fmtMetric(g.metric, g.target))
      + '（' + p.pct + '%）</b><span class="' + NS + 'tag ' + jm.cls + '">' + esc(jm.t) + '</span></div>'
      + progressBar(p, g)
      + '<div class="' + NS + 'gbasis">' + esc(p.basis) + '</div>'
      + '<div class="' + NS + 'hint" style="margin-top:5px">'
      + esc((METRICS[g.metric] || METRICS.hours).hint) + '。竖线是时间进度（' + p.expect + '%）—— '
      + '只看百分比会把"时间还没到"误读成"做得很好"。</div></div>'
  }

  function viewGoalEditor(ctx, S) {
    var d = S.goalEdit
    var g = d.id ? findGoal(ctx, d.id) : null
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd">'
      + '<h4>' + (g ? '编辑目标' : '新建目标') + '</h4>'
      + '<span class="' + NS + 'acts" style="margin:0"><button class="' + NS + 'btn" data-act="g-cancel">返回列表</button></span></div>')
    if (S.goalErr) out.push('<div class="' + NS + 'err" style="margin-bottom:8px">' + esc(S.goalErr) + '</div>')
    out.push('<div class="' + NS + 'form">')
    out.push('<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">目标标题（写成一个能判定的句子）</span>'
      + '<input class="' + NS + 'inp" data-role="g-title" maxlength="60" value="' + esc(d.title) + '"'
      + ' placeholder="例：本周专注 10 小时 / 清掉 20 道待回顾错题"></div>')
    out.push('<div class="' + NS + 'frow">'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">指标</span><select class="' + NS + 'inp" data-act="g-metric">'
      + ['hours', 'tasks', 'mistakes', 'custom'].map(function (k) {
        return '<option value="' + k + '"' + (d.metric === k ? ' selected' : '') + '>' + esc(METRICS[k].t) + '</option>'
      }).join('') + '</select></div>'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">目标值' + (METRICS[d.metric].u ? '（' + esc(METRICS[d.metric].u) + '）' : '') + '</span>'
      + '<input class="' + NS + 'inp" type="number" min="0" step="1" data-role="g-target" value="' + num(d.target, 0) + '"></div>'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">周期</span><select class="' + NS + 'inp" data-act="g-period">'
      + ['week', 'month', 'custom'].map(function (k) {
        return '<option value="' + k + '"' + (d.period === k ? ' selected' : '') + '>' + esc(PERIODS[k].t) + '</option>'
      }).join('') + '</select></div>'
      + '</div>')
    out.push('<div class="' + NS + 'frow">'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">起始日</span>'
      + '<input class="' + NS + 'inp" type="date" data-role="g-start" value="' + esc(d.startDay) + '"' + (d.period === 'custom' ? '' : ' disabled') + '></div>'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">截止日</span>'
      + '<input class="' + NS + 'inp" type="date" data-role="g-end" value="' + esc(d.endDay) + '"' + (d.period === 'custom' ? '' : ' disabled') + '></div>'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">备注（为什么定这个数）</span>'
      + '<input class="' + NS + 'inp" data-role="g-note" maxlength="300" value="' + esc(d.note) + '" placeholder="选填"></div>'
      + '</div>')
    if (d.period !== 'custom') {
      out.push('<div class="' + NS + 'hint">周期选「' + esc(PERIODS[d.period].t) + '」时，起止日按今天自动算：'
        + esc(d.startDay) + ' → ' + esc(d.endDay) + '。想跨周/跨月请切到「自定义区间」。</div>')
    }
    out.push('<div data-region="gprev">' + goalPreviewHTML(S) + '</div>')
    out.push('<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="g-save">保存</button>'
      + (g ? '<button class="' + NS + 'btn" data-act="g-save-new">保存并再建一个</button>' : '')
      + '<button class="' + NS + 'btn" data-act="g-cancel">取消</button>'
      + (g ? '<button class="' + NS + 'btn dan" data-act="g-del" data-id="' + esc(g.id) + '">删除这个目标</button>' : '')
      + '</div>')
    out.push('</div></section>')
    return out.join('')
  }

  function viewGoals(ctx, S) {
    if (S.goalEdit) return viewGoalEditor(ctx, S)
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('target', '目') + ' 学习目标</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn pri" data-act="g-new">' + I('cpPlus', '+') + ' 新建目标</button>'
      + '</span></div>')
    out.push('<div class="' + NS + 'frow" style="margin-bottom:10px">'
      + '<div class="' + NS + 'fcol" style="flex:2"><input class="' + NS + 'inp" data-role="q-goals" value="' + esc(S.gq)
      + '" placeholder="搜索标题或备注"></div>'
      + '<div class="' + NS + 'fcol"><select class="' + NS + 'inp" data-act="f-gstatus">'
      + [['active', '进行中'], ['done', '已达成'], ['archived', '已归档'], ['all', '全部状态']].map(function (x) {
        return '<option value="' + x[0] + '"' + (S.gstatus === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'
      }).join('') + '</select></div>'
      + '<div class="' + NS + 'fcol"><select class="' + NS + 'inp" data-act="f-gmetric">'
      + '<option value="">全部指标</option>'
      + ['hours', 'tasks', 'mistakes', 'custom'].map(function (k) {
        return '<option value="' + k + '"' + (S.gmetric === k ? ' selected' : '') + '>' + esc(METRICS[k].t) + '</option>'
      }).join('') + '</select></div>'
      + '<div class="' + NS + 'fcol"><select class="' + NS + 'inp" data-act="f-gsort">'
      + [['smart', '按紧迫程度'], ['end', '按截止日'], ['pct', '按完成度'], ['new', '按最近改动']].map(function (x) {
        return '<option value="' + x[0] + '"' + (S.gsort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'
      }).join('') + '</select></div>'
      + '</div>')
    out.push('<div data-region="list">' + goalsListHTML(ctx, S) + '</div>')
    out.push('<div class="' + NS + 'hint" style="margin-top:9px">目标达成后点「归档」收进历史；'
      + '周期一过，插件会在下次打开时自动结算（达成的记达成，没达成的记归档），下次仍能查当时的数字。</div>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 12. 视图：周报档案（列表 / 编辑 / 对比） ══════════════ */

  function toLines(v, bySentence) {
    var s = String(v == null ? '' : v)
    var arr = bySentence ? s.split(/[。；;\n]+/) : s.split(/\n+/)
    return arr.map(flat).filter(function (x) { return !!x })
  }
  /**
   * 并排 diff：左列只放 A 的句子，右列只放 B 的句子。
   * 共同句标 '='，A 独有标 '-'，B 独有标 '+' —— 不做语义相似度，
   * 换个说法就是"一删一增"，这是故意的：它只回答"字面上变了什么"。
   */
  function diffSide(A, B) {
    var eq = A.join('') === B.join('')
    var a = [], b = []
    A.forEach(function (x) { a.push({ t: x, cls: B.indexOf(x) >= 0 ? 'same' : 'rem' }) })
    B.forEach(function (x) { b.push({ t: x, cls: A.indexOf(x) >= 0 ? 'same' : 'add' }) })
    return { eq: eq, a: a, b: b }
  }
  function sideColHTML(title, rows, emptyText) {
    return '<div class="' + NS + 'dcol"><h5>' + esc(title) + '</h5>'
      + (rows.length
        ? rows.map(function (r) { return '<div class="' + NS + 'dline ' + r.cls + '">' + esc(r.t) + '</div>' }).join('')
        : '<div class="' + NS + 'mini">' + esc(emptyText) + '</div>')
      + '</div>'
  }
  /** 一段并排对比：A / B 各一列；两份一样就只标"两份相同"，不假装有差异 */
  function cmpSectionHTML(title, labelA, A, labelB, B, emptyA, emptyB) {
    var d = diffSide(A, B)
    return '<div class="' + NS + 'dsec"><h5>' + esc(title)
      + (d.eq ? ' <span class="' + NS + 'tag na">两份相同</span>' : '') + '</h5>'
      + '<div class="' + NS + 'diff">'
      + sideColHTML(labelA, d.a, emptyA) + sideColHTML(labelB, d.b, emptyB)
      + '</div></div>'
  }

  function compareHTML(ctx, S) {
    var A = findReview(ctx, S.cmpA)
    var B = findReview(ctx, S.cmpB)
    if (!A || !B) {
      if (S.reviews.length < 2) {
        return '<section class="' + NS + 'card"><h4>对比两份周报</h4>'
          + '<div class="' + NS + 'empty">档案里现在只有 ' + S.reviews.length + ' 份周报，还不够对比。'
          + '等下周再存一份（AI 或手写都行），就能并排看「结论 / 原因 / 动作」这三段到底哪里变了。</div></section>'
      }
      return '<section class="' + NS + 'card"><h4>对比两份周报</h4>'
        + '<div class="' + NS + 'empty">在下面任意两份周报上点「选作 A」「选作 B」，这里会并排比三段：'
        + '结论 / 原因 / 动作。<br>只有两份都选了才出对比。</div></section>'
    }
    var out = ['<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>对比两份周报</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn sm" data-act="r-cmp-clear">清空选择</button></span></div>'
      + '<div class="' + NS + 'mini" style="margin-bottom:8px">A = ' + esc(A.weekKey) + '（' + esc(new Date(A.at).toLocaleDateString())
      + '）　B = ' + esc(B.weekKey) + '（' + esc(new Date(B.at).toLocaleDateString()) + '）'
      + '　<span style="color:var(--danger,#d9534f)">-</span> 只在 A ／ '
      + '<span style="color:var(--ok,#2e9e5b)">+</span> 只在 B</div>']

    out.push(cmpSectionHTML('一、结论', 'A · ' + A.weekKey, toLines(A.verdict, true),
      'B · ' + B.weekKey, toLines(B.verdict, true), 'A 这份没写结论', 'B 这份没写结论'))
    out.push(cmpSectionHTML('二、原因（含趋势）', 'A · ' + A.weekKey, toLines(A.trend, true).concat(A.causes),
      'B · ' + B.weekKey, toLines(B.trend, true).concat(B.causes), 'A 只有结论，没写原因', 'B 只有结论，没写原因'))
    out.push(cmpSectionHTML('三、动作', 'A · ' + A.weekKey, A.actions,
      'B · ' + B.weekKey, B.actions, 'A 没写动作', 'B 没写动作'))
    out.push('<div class="' + NS + 'hint" style="margin-top:9px">对比逐句比字面，不做语义改写：'
      + '同一句话换个说法会显示成"一删一增"。共同句标 =，左列 - 是 A 有 B 没有，右列 + 是 B 有 A 没有。</div>')
    out.push('</section>')
    return out.join('')
  }

  function reviewsFiltered(S) {
    var q = flat(S.rq).toLowerCase()
    var list = S.reviews.filter(function (r) {
      if (S.rpin === 'pinned' && !r.pinned) return false
      if (q) {
        var hay = (r.weekKey + ' ' + r.verdict + ' ' + r.trend + ' ' + r.causes.join(' ') + ' ' + r.actions.join(' ')).toLowerCase()
        if (hay.indexOf(q) < 0) return false
      }
      return true
    })
    var sort = S.rsort || 'new'
    list.sort(function (a, b) {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (sort === 'week') return String(b.weekKey).localeCompare(String(a.weekKey))
      if (sort === 'old') return a.at - b.at
      return b.at - a.at
    })
    return list
  }

  function reviewCardHTML(ctx, S, r) {
    var open = S.revOpen === r.id
    var out = []
    out.push('<div class="' + NS + 'gcard" data-id="' + esc(r.id) + '">')
    out.push('<div class="' + NS + 'gtop"><div class="' + NS + 'gttl">'
      + (r.pinned ? '<span class="' + NS + 'tag good">置顶</span> ' : '')
      + esc(r.weekKey) + ' · <span style="font-weight:400">' + esc(r.verdict || '（没写结论）') + '</span></div>'
      + '<div class="' + NS + 'ga">'
      + '<button class="' + NS + 'btn sm" data-act="r-open" data-id="' + esc(r.id) + '">' + (open ? '收起' : '展开') + '</button>'
      + '<button class="' + NS + 'btn sm" data-act="r-pin" data-id="' + esc(r.id) + '">' + (r.pinned ? '取消置顶' : '置顶') + '</button>'
      + '<button class="' + NS + 'btn sm" data-act="r-pick" data-id="' + esc(r.id) + '" data-v="a">选作 A</button>'
      + '<button class="' + NS + 'btn sm" data-act="r-pick" data-id="' + esc(r.id) + '" data-v="b">选作 B</button>'
      + '<button class="' + NS + 'btn sm" data-act="r-edit" data-id="' + esc(r.id) + '">编辑</button>'
      + '<button class="' + NS + 'btn sm" data-act="r-export" data-id="' + esc(r.id) + '">导出</button>'
      + '<button class="' + NS + 'btn sm dan" data-act="r-del" data-id="' + esc(r.id) + '" title="删除这份周报">' + I('cpTrash', '删除') + '</button>'
      + '</div></div>')
    out.push('<div class="' + NS + 'gmeta">' + esc(fmtWhen(r.at))
      + ' · ' + (r.source === 'ai' ? 'AI 生成' : '手写')
      + (S.cmpA === r.id ? ' · 已选为 A' : '') + (S.cmpB === r.id ? ' · 已选为 B' : '') + '</div>')
    if (r.trend) {
      out.push('<div style="font-size:11.5px;line-height:1.75;margin-top:5px;color:var(--text-secondary)">'
        + esc(open ? r.trend : trunc(r.trend, 120)) + '</div>')
    }
    if (open) {
      if (r.causes.length) {
        out.push('<div style="margin-top:8px"><div class="' + NS + 'lbl">可能的原因</div>'
          + r.causes.map(function (x, i) {
            return '<div class="' + NS + 'dline" style="padding-left:16px">' + (i + 1) + '. ' + esc(x) + '</div>'
          }).join('') + '</div>')
      }
      if (r.actions.length) {
        out.push('<div style="margin-top:8px"><div class="' + NS + 'lbl">接下来做的</div>'
          + r.actions.map(function (x, i) {
            return '<div class="' + NS + 'dline" style="padding-left:16px">' + (i + 1) + '. ' + esc(x) + '</div>'
          }).join('') + '</div>')
      }
      if (!r.causes.length && !r.actions.length) {
        out.push('<div class="' + NS + 'mini" style="margin-top:6px">这份只写了结论，没有原因和动作。'
          + '点「改」把当时的判断补上 —— 半年前回看时，只有结论是读不出东西的。</div>')
      }
    }
    out.push('</div>')
    return out.join('')
  }

  function reviewsListHTML(ctx, S) {
    var list = reviewsFiltered(S)
    var pg = pageSlice(list, S, 'reviews')
    var out = ['<div class="' + NS + 'card-hd" style="margin-bottom:8px"><h4 style="margin:0">档案里 '
      + list.length + ' 份周报</h4>'
      + (S.cmpA || S.cmpB ? '<span class="' + NS + 'mini">A：' + esc((findReview(ctx, S.cmpA) || {}).weekKey || '未选')
        + '　B：' + esc((findReview(ctx, S.cmpB) || {}).weekKey || '未选') + '</span>' : '')
      + '</div>']
    if (!list.length) {
      out.push('<div class="' + NS + 'empty">'
        + (S.reviews.length ? '当前筛选下没有周报，清空搜索词或切回「全部」。'
          : '档案里还没有周报。两种来源都可以：点「AI 写一份」让模型读最近 14 天快照，'
            + '或点「手写一份」自己写结论。存进来之后才能置顶、对比、导出。')
        + '</div>')
    } else {
      pg.items.forEach(function (r) { out.push(reviewCardHTML(ctx, S, r)) })
      out.push(pagerHTML(S, pg.total, 'reviews', pg.page))
    }
    return out.join('')
  }

  function viewReviews(ctx, S) {
    var out = []
    var c = S.review
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBrain', '周') + ' 周报档案</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="r-ai">' + (S.reviewBusy ? '分析中…' : (c ? '重新分析' : 'AI 写一份')) + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">AI 未配置</button>')
      + '<button class="' + NS + 'btn" data-act="r-new">手写一份</button>'
      + '<button class="' + NS + 'btn" data-act="export-reviews">导出全部</button>'
      + '</span></div>')
    if (!aiReady(ctx)) {
      out.push('<div class="' + NS + 'hint" style="margin-bottom:8px">AI 不可用时不影响档案：手写、置顶、对比、导出全部本地可用。'
        + '去「设置 → AI 接口」配置后，这里会多一个「AI 写一份」按钮。</div>')
    }
    if (S.reviewErr) {
      out.push('<div class="' + NS + 'note warn"><div><b>没能生成</b>' + esc(S.reviewErr) + '</div></div>')
    }

    if (S.revEdit) {
      var d = S.revEdit
      out.push('<div style="border:1px solid var(--accent-text);border-radius:11px;padding:11px 13px;margin-bottom:10px">')
      out.push('<div class="' + NS + 'card-hd"><h4>' + (d.id ? '编辑周报' : '手写一份周报') + '</h4>'
        + '<span class="' + NS + 'mini">周号自动按今天算，可改</span></div>')
      if (S.revErr) out.push('<div class="' + NS + 'err" style="margin-bottom:7px">' + esc(S.revErr) + '</div>')
      out.push('<div class="' + NS + 'form">'
        + '<div class="' + NS + 'frow">'
        + '<div class="' + NS + 'fcol" style="flex:0 0 130px"><span class="' + NS + 'lbl">周号</span>'
        + '<input class="' + NS + 'inp" data-role="rev-week" value="' + esc(d.weekKey) + '" placeholder="2026-W48"></div>'
        + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">结论（一句话，带数字）</span>'
        + '<input class="' + NS + 'inp" data-role="rev-verdict" maxlength="200" value="' + esc(d.verdict) + '"'
        + ' placeholder="例：本周日均 3.2h，比上周低 0.8h，主要掉在周三周四"></div>'
        + '</div>'
        + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">趋势 / 说明</span>'
        + '<textarea class="' + NS + 'ta" data-role="rev-trend" rows="3" placeholder="升/降/平，以及是哪几天造成的">'
        + esc(d.trend) + '</textarea></div>'
        + '<div class="' + NS + 'frow">'
        + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">可能的原因（一行一条）</span>'
        + '<textarea class="' + NS + 'ta" data-role="rev-causes" rows="3" placeholder="写清是有证据的，还是猜测">'
        + esc(d.causes) + '</textarea></div>'
        + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">接下来做的（一行一条，要能执行）</span>'
        + '<textarea class="' + NS + 'ta" data-role="rev-actions" rows="3" placeholder="不要写「多复习」这种无法执行的">'
        + esc(d.actions) + '</textarea></div>'
        + '</div>'
        + '<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="r-save">存入档案</button>'
        + '<button class="' + NS + 'btn" data-act="r-cancel">取消</button>'
        + '</div></div></div>')
    }

    if (c && !S.revEdit) {
      out.push('<div class="' + NS + 'note good" style="border-left-width:4px"><div>'
        + '<b>AI 刚写了一份（还没存进档案）</b>'
        + esc(c.verdict || '（无结论）')
        + (c.trend ? '<div style="margin-top:5px;color:var(--text-secondary)">' + esc(c.trend) + '</div>' : '')
        + (c.causes.length ? '<div style="margin-top:6px"><span class="' + NS + 'lbl">原因</span>'
          + c.causes.map(function (x, i) { return '<div>' + (i + 1) + '. ' + esc(x) + '</div>' }).join('') + '</div>' : '')
        + (c.actions.length ? '<div style="margin-top:6px"><span class="' + NS + 'lbl">动作</span>'
          + c.actions.map(function (x, i) { return '<div>' + (i + 1) + '. ' + esc(x) + '</div>' }).join('') + '</div>' : '')
        + '<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="r-archive-ai">存入档案</button>'
        + '<button class="' + NS + 'btn" data-act="r-edit-ai">先改改再存</button>'
        + '<button class="' + NS + 'btn dan" data-act="r-discard-ai">丢弃</button>'
        + '</div>'
        + '<div class="' + NS + 'mini" style="margin-top:6px">生成于 ' + esc(fmtWhen(c.at))
        + ' · 基于 ' + esc(String(c.key || '').split('|')[1] || '?') + ' 条快照。'
        + (c.key && c.key !== reviewKey(S.hist) ? ' <b>快照已变，这份结论基于旧数据。</b>' : '')
        + '</div></div></div>')
    }

    out.push(compareHTML(ctx, S))

    out.push('<div class="' + NS + 'frow" style="margin:10px 0 0">'
      + '<div class="' + NS + 'fcol" style="flex:2"><input class="' + NS + 'inp" data-role="q-reviews" value="' + esc(S.rq)
      + '" placeholder="搜索结论 / 原因 / 动作 / 周号"></div>'
      + '<div class="' + NS + 'fcol"><select class="' + NS + 'inp" data-act="f-rpin">'
      + [['all', '全部周报'], ['pinned', '只看置顶']].map(function (x) {
        return '<option value="' + x[0] + '"' + (S.rpin === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'
      }).join('') + '</select></div>'
      + '<div class="' + NS + 'fcol"><select class="' + NS + 'inp" data-act="f-rsort">'
      + [['new', '最新优先'], ['old', '最早优先'], ['week', '按周号']].map(function (x) {
        return '<option value="' + x[0] + '"' + (S.rsort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'
      }).join('') + '</select></div>'
      + '</div>')
    out.push('<div data-region="list">' + reviewsListHTML(ctx, S) + '</div>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 13. 视图：观察笔记（时间线） ══════════════ */

  function marksFiltered(S) {
    var q = flat(S.mq).toLowerCase()
    return S.marks.filter(function (m) {
      if (S.mtag && m.tags.indexOf(S.mtag) < 0) return false
      if (q) {
        var hay = (m.text + ' ' + m.tags.join(' ') + ' ' + m.day).toLowerCase()
        if (hay.indexOf(q) < 0) return false
      }
      return true
    })
  }

  function marksListHTML(ctx, S) {
    var list = marksFiltered(S)
    var pg = pageSlice(list, S, 'marks')
    var out = ['<div class="' + NS + 'card-hd" style="margin-bottom:6px"><h4 style="margin:0">时间线 · '
      + list.length + ' 条</h4>'
      + (S.mtag ? '<span class="' + NS + 'mini">标签：' + esc(S.mtag) + '</span>' : '') + '</div>']
    if (!list.length) {
      out.push('<div class="' + NS + 'empty">'
        + (S.marks.length ? '没有匹配的笔记。换个词，或点掉标签筛选。'
          : '还没有笔记。它记的是"今天发现了什么"：一道题的卡点、一种题型的规律、一句老师的话。'
            + '写的时候顺手打个标签（如"数学""阅读""心态"），以后能按标签翻回来。')
        + '</div>')
      return out.join('')
    }
    var lastDay = ''
    out.push('<div class="' + NS + 'tl">')
    pg.items.forEach(function (m) {
      if (m.day !== lastDay) {
        lastDay = m.day
        out.push('<div class="' + NS + 'tl-day">' + esc(m.day) + '</div>')
      }
      out.push('<div class="' + NS + 'tli" data-id="' + esc(m.id) + '"><div class="' + NS + 'tlb">'
        + '<div class="' + NS + 'tlt">' + esc(m.text) + '</div>'
        + '<div class="' + NS + 'tlf">'
        + m.tags.map(function (t) {
          return '<button class="' + NS + 'tag" data-act="m-tag" data-v="' + esc(t) + '">#' + esc(t) + '</button>'
        }).join('')
        + '<span>' + esc(new Date(m.createdAt).toLocaleTimeString().slice(0, 5)) + '</span>'
        + '<span style="flex:1"></span>'
        + '<button class="' + NS + 'btn sm" data-act="m-edit" data-id="' + esc(m.id) + '">改</button>'
        + '<button class="' + NS + 'btn sm dan" data-act="m-del" data-id="' + esc(m.id) + '">删</button>'
        + '</div></div></div>')
    })
    out.push('</div>')
    out.push(pagerHTML(S, pg.total, 'marks', pg.page))
    return out.join('')
  }

  function viewMarks(ctx, S) {
    var d = S.markDraft || { id: '', day: dkey(), text: '', tags: '' }
    var tags = allTags(S.marks)
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('fileText', '记') + ' ' + (d.id ? '修改这条笔记' : '记一条观察') + '</h4>'
      + '<span class="' + NS + 'mini" data-role="mark-count">' + String(d.text || '').length + ' 字</span></div>')
    out.push('<div class="' + NS + 'form">'
      + '<textarea class="' + NS + 'ta" data-role="mark-text" rows="3" maxlength="600"'
      + ' placeholder="今天发现了什么？（例：立体几何求二面角，先找棱的垂面比直接建系快）">' + esc(d.text) + '</textarea>')
    out.push('<div class="' + NS + 'frow">'
      + '<div class="' + NS + 'fcol"><span class="' + NS + 'lbl">标签（逗号分隔，最多 6 个）</span>'
      + '<input class="' + NS + 'inp" data-role="mark-tags" value="' + esc(d.tags) + '" placeholder="数学, 方法"></div>'
      + '<div class="' + NS + 'fcol" style="flex:0 0 150px"><span class="' + NS + 'lbl">日期</span>'
      + '<input class="' + NS + 'inp" type="date" data-role="mark-day" value="' + esc(d.day || dkey()) + '"></div>'
      + '</div>')
    out.push('<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="m-save">' + (d.id ? '保存修改' : '存进时间线') + '</button>'
      + (d.id ? '<button class="' + NS + 'btn" data-act="m-cancel">取消</button>' : '')
      + '<span class="' + NS + 'mini" style="align-self:center">写一半切走不会丢（草稿保留）</span>'
      + '</div></div></section>')

    out.push('<section class="' + NS + 'card">')
    out.push('<div class="' + NS + 'frow" style="margin-bottom:8px">'
      + '<div class="' + NS + 'fcol" style="flex:2"><input class="' + NS + 'inp" data-role="q-marks" value="' + esc(S.mq)
      + '" placeholder="搜内容、标签或日期"></div>'
      + '</div>')
    if (tags.length) {
      out.push('<div class="' + NS + 'tags" style="margin-bottom:8px">'
        + '<button class="' + NS + 'tag' + (S.mtag ? '' : ' on') + '" data-act="m-tag" data-v="">全部</button>'
        + tags.slice(0, 14).map(function (t) {
          return '<button class="' + NS + 'tag' + (S.mtag === t ? ' on' : '') + '" data-act="m-tag" data-v="' + esc(t) + '">#' + esc(t) + '</button>'
        }).join('') + '</div>')
    }
    out.push('<div data-region="list">' + marksListHTML(ctx, S) + '</div>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 14. 视图：趋势 / 待办 / 历史 / 设置 ══════════════ */

  function viewTrend(ctx, S) {
    var out = []
    var series = seriesOf(S.hist, S.cfg.days, 'hours')
    var st = statsOf(series)
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd">'
      + '<h4>专注趋势 · 近 ' + S.cfg.days + ' 天</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + [7, 14, 30].map(function (n) {
        return '<button class="' + NS + 'btn' + (S.cfg.days === n ? ' pri' : '') + '" data-act="days" data-v="' + n + '">' + n + ' 天</button>'
      }).join('') + '</span></div>')
    out.push('<div class="' + NS + 'g"><div><b>' + fmtH(st.sum) + '</b><span>累计</span></div>'
      + '<div><b>' + fmtH(st.avg) + '</b><span>日均</span></div>'
      + '<div><b>' + fmtH(st.max) + '</b><span>最高一天</span></div></div>')
    out.push(barChart(series, 'hours'))
    out.push('<div class="' + NS + 'hint" style="margin-top:6px">快照里的时长是<b>累计值</b>，柱子画的是当天记录到的累计数；'
      + '目标进度用的是相邻两天的差值，两者口径不同，别互相印证。</div>')
    out.push('</section>')
    out.push('<section class="' + NS + 'card"><h4>逐日明细</h4>'
      + '<table class="' + NS + 'table"><thead><tr><th>日期</th><th>累计时长</th><th>任务</th><th>错题</th><th>待回顾</th></tr></thead><tbody>'
      + series.slice().reverse().map(function (x) {
        var rec = null
        S.hist.forEach(function (r) { if (r.day === x.day) rec = r })
        return '<tr><td>' + esc(x.day) + '</td><td>' + (x.has ? fmtH(x.v) : '—') + '</td><td>'
          + (rec ? rec.done + '/' + rec.tasks : '—') + '</td><td>' + (rec ? rec.mistakes : '—')
          + '</td><td>' + (rec ? rec.due : '—') + '</td></tr>'
      }).join('') + '</tbody></table></section>')
    return out.join('')
  }

  function viewTodos(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>待办优先级（分数越高越该先做）</h4>'
      + '<span class="' + NS + 'mini">离遗忘最近 / 离考试最近</span></div>')
    if (!S.todos.length) out.push('<div class="' + NS + 'empty">当前没有待办。各页都清完了 —— 这时更该回「目标」看看下一件事定得对不对。</div>')
    else S.todos.forEach(function (t, i) {
      out.push('<div class="' + NS + 'row"><span>' + (i + 1) + '. ' + esc(t.title) + ' · ' + esc(t.detail) + '</span>'
        + '<span>' + (t.act ? '<button class="' + NS + 'btn sm" data-act="goto" data-v="' + esc(t.act) + '">去处理</button> ' : '')
        + '<b>' + t.score + '</b></span></div>')
    })
    out.push('</section>')
    return out.join('')
  }

  function viewHistory(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>历史快照（每天最多一条）</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn" data-act="record-force">立即记录</button>'
      + '<button class="' + NS + 'btn" data-act="export-history">导出快照 JSON</button>'
      + '<button class="' + NS + 'btn dan" data-act="clear-history">清空历史</button>'
      + '</span></div>')
    if (!S.hist.length) {
      out.push('<div class="' + NS + 'empty">还没有快照。插件每天自动记一条；也可以在上面手动「立即记录」。'
        + '没快照时目标进度会显示"数据不足"，不会编一个百分比。</div>')
    } else {
      out.push('<table class="' + NS + 'table"><thead><tr><th>日期</th><th>时长</th><th>任务</th><th>错题</th><th>词汇</th></tr></thead><tbody>')
      S.hist.slice().reverse().slice(0, 60).forEach(function (r) {
        out.push('<tr><td>' + esc(r.day) + '</td><td>' + fmtH(r.hours) + '</td><td>'
          + r.done + '/' + r.tasks + '</td><td>' + r.mistakes + '</td><td>' + r.vocab + '</td></tr>')
      })
      out.push('</tbody></table>')
      if (S.hist.length > 60) out.push('<p class="' + NS + 'mini">仅显示最近 60 条，导出文件里是全部 ' + S.hist.length + ' 条。</p>')
    }
    out.push('</section>')
    return out.join('')
  }

  /** 数据体检：找出会让"进度/趋势"失真的脏数据。这是镜子，不是修数据的地方 ——
   * 修数据要回原页（专注页/错题页），插件只报告，避免第三份写入口径。 */
  function auditHTML(ctx, S) {
    var d = S.snap
    var issues = []
    var hours = d.raw || {}
    var future = 0, negative = 0, huge = 0, todayKey = dkey()
    Object.keys(hours).forEach(function (k) {
      var v = num(hours[k])
      if (isDay(k) && k > todayKey) future++
      if (v < 0) negative++
      if (v > 24) huge++
    })
    if (future) issues.push({ level: 'warn', title: future + ' 条未来日期的时长',
      body: 'studyHours 里有晚于今天的日期。可能是时区或测试写入，会让"累计时长"虚高，目标进度跟着虚高。回专注页核对。' })
    if (negative) issues.push({ level: 'warn', title: negative + ' 条负数时长',
      body: '负数时长会把日均拉低。这类数据本插件只读不改。' })
    if (huge) issues.push({ level: 'warn', title: huge + ' 条超过 24 小时',
      body: '单日时长不可能超过 24 小时。通常是把分钟当成小时写进去了 —— 用小时目标时尤其会算出离谱的超前。' })
    if (!Object.keys(hours).length) issues.push({ level: 'info', title: '还没有学习时长记录',
      body: '专注页完成一轮后这里才有数据。在那之前本插件不会用"虚构的 0"去做趋势判断。' })
    if (d.tasks && d.done > d.tasks) issues.push({ level: 'warn', title: '完成任务数大于任务总数',
      body: d.done + ' > ' + d.tasks + '。可能是任务被删除后计数没同步，完成率会失真。' })
    if (S.goals.length && !S.hist.length) issues.push({ level: 'info', title: '有目标但没有快照',
      body: '目标进度全部会显示"数据不足"。这是真实状态，不是 bug —— 等第一天的快照落下来。' })
    if (!issues.length) issues.push({ level: 'good', title: '没发现明显脏数据',
      body: '时长、任务、错题的基本形态都正常。这不能证明数据完整，只是没看到自相矛盾的值。' })
    return '<h4>' + I('cpWarn', '检') + ' 数据体检</h4>'
      + issues.map(function (x) {
        return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>' + esc(x.body) + '</div></div>'
      }).join('')
      + '<table class="' + NS + 'table" style="margin-top:10px"><thead><tr><th>指标</th><th>来源</th><th>本插件是否改写</th></tr></thead><tbody>'
      + [['当前时长', 'Store.studyHours', '只读'], ['任务完成', 'Store.tasks[].done', '只读'],
        ['错题待回顾', 'Store.mistakes[].reviewedAt', '只读'], ['连续打卡', 'Store.studyStreak()', '只读'],
        ['距考试', 'settings.examDate + U.daysTo', '只读'],
        ['历史快照', 'ctx.data(ipHistory)', '写（每天一条）'],
        ['目标 / 周报 / 笔记', 'ctx.data(ipGoals/ipReviews/ipMarks)', '写（只动自己的）']]
        .map(function (r) { return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td><td>' + esc(r[2]) + '</td></tr>' }).join('')
      + '</tbody></table>'
  }

  function viewConfig(ctx, S) {
    var c = S.cfg
    var out = []
    out.push('<section class="' + NS + 'card"><h4>插件设置</h4>')
    out.push('<div class="' + NS + 'field"><label>趋势默认天数</label><select data-act="cfg-days">'
      + [7, 14, 30].map(function (n) { return '<option value="' + n + '"' + (c.days === n ? ' selected' : '') + '>' + n + ' 天</option>' }).join('')
      + '</select></div>')
    out.push('<div class="' + NS + 'field"><label>每天自动记录快照</label>'
      + '<button class="' + NS + 'btn' + (c.autoRecord ? ' pri' : '') + '" data-act="cfg-auto">' + (c.autoRecord ? '已开启' : '已关闭') + '</button></div>')
    out.push('<div class="' + NS + 'field"><label>低时长提醒阈值（小时）</label>'
      + '<input type="number" min="0" max="12" step="0.5" value="' + c.warnLowHours + '" data-act="cfg-warn" style="width:74px"></div>')
    out.push('<div class="' + NS + 'field"><label>待办里优先考虑错题</label>'
      + '<button class="' + NS + 'btn' + (c.focusOnDue ? ' pri' : '') + '" data-act="cfg-focus">' + (c.focusOnDue ? '是' : '否') + '</button></div>')
    out.push('<div class="' + NS + 'field"><label>常驻面板</label>'
      + '<button class="' + NS + 'btn' + (c.showPanel ? ' pri' : '') + '" data-act="cfg-panel">' + (c.showPanel ? '显示' : '隐藏') + '</button></div>')
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>档案备份与恢复</h4>'
      + '<span class="' + NS + 'acts" style="margin:0">'
      + '<button class="' + NS + 'btn" data-act="export-json">导出 JSON 备份</button>'
      + '<button class="' + NS + 'btn" data-act="export-md">导出 Markdown 报告</button>'
      + '</span></div>')
    out.push('<div class="' + NS + 'mini">备份包含 <b>目标 ' + S.goals.length + ' 个 · 周报 ' + S.reviews.length
      + ' 份 · 笔记 ' + S.marks.length + ' 条</b>（快照另有导出入口，在「历史」页）。'
      + '备份是给未来的自己用的：换设备、误删、想回看半年前定的目标，都靠它。</div>')
    out.push('<div class="' + NS + 'sep"></div>')
    out.push('<div class="' + NS + 'lbl">把备份粘回来（按 id 合并；不会删掉本机已有内容）</div>')
    out.push('<textarea class="' + NS + 'ta" data-role="imp-json" rows="4" placeholder=\'{"goals":[],"reviews":[],"marks":[]}\'>'
      + esc(S.impJson) + '</textarea>')
    if (S.impMsg) {
      out.push('<div class="' + NS + 'note ' + (S.impOk ? 'good' : 'warn') + '" style="margin-top:8px"><div>'
        + esc(S.impMsg) + '</div></div>')
    }
    out.push('<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="imp-run">合并进档案</button>'
      + '<button class="' + NS + 'btn" data-act="imp-clear">清空输入框</button>'
      + '<button class="' + NS + 'btn dan" data-act="clear-archive">清空档案（保留快照）</button>'
      + '</div>')
    out.push('</section>')

    out.push('<section class="' + NS + 'card">' + auditHTML(ctx, S) + '</section>')
    out.push('<section class="' + NS + 'card"><h4>数据在哪</h4>'
      + '<p class="' + NS + 'mini" style="margin:0">目标、周报、笔记、快照全部存在本机插件数据（ctx.data）里，'
      + '不上传、不进云同步的 Store 主集合。上限：目标 ' + MAX_GOALS + ' 个 / 周报 ' + MAX_REVIEWS
      + ' 份 / 笔记 ' + MAX_MARKS + ' 条 / 快照 ' + MAX_HISTORY + ' 条，超了丢最老的。'
      + '清空档案不会动快照与站内数据，但<b>不可撤销</b> —— 先导出。</p></section>')
    return out.join('')
  }

  var VIEWS = [
    { k: 'file', t: '总览', f: viewFile },
    { k: 'goals', t: '目标', f: viewGoals },
    { k: 'reviews', t: '周报', f: viewReviews },
    { k: 'marks', t: '笔记', f: viewMarks },
    { k: 'trend', t: '趋势', f: viewTrend },
    { k: 'todos', t: '待办', f: viewTodos },
    { k: 'history', t: '历史', f: viewHistory },
    { k: 'config', t: '设置', f: viewConfig }
  ]

  /* ══════════════ 15. AI 周报（读快照 → 产出结构化周报） ══════════════ */

  function reviewKey(hist) {
    var last = hist.length ? hist[hist.length - 1] : null
    return (last ? last.day : 'none') + '|' + hist.length
  }
  function reviewGet(ctx) {
    var got = dGet(ctx, K_REVIEW, null)
    if (!got || typeof got !== 'object' || !got.at) return null
    if (!Array.isArray(got.causes)) got.causes = []
    if (!Array.isArray(got.actions)) got.actions = []
    return got
  }
  function reviewSave(ctx, obj) {
    dSet(ctx, K_REVIEW, obj)
    return obj
  }
  function aiReady(ctx) {
    try { return !!(ctx && ctx.ai && typeof ctx.ai.has === 'function' && ctx.ai.has()) } catch (e) { return false }
  }

  function buildReviewInput(S) {
    var hist = S.hist.slice(-14)
    var d = S.snap
    var lines = []
    lines.push('近 ' + hist.length + ' 天逐日快照（日期|时长h|任务完成/总数|错题|待回顾）：')
    hist.forEach(function (r) {
      lines.push(r.day + '|' + (Math.round(num(r.hours) * 10) / 10) + '|' + num(r.done) + '/' + num(r.tasks)
        + '|' + num(r.mistakes) + '|' + num(r.due))
    })
    lines.push('')
    lines.push('当前：距考研 ' + d.left + ' 天，连续打卡 ' + d.streak + ' 天，'
      + '任务完成 ' + d.done + '/' + d.tasks + '（' + d.rate + '%），错题待回顾 ' + d.due
      + ' 道，拍题待复习约 ' + d.photoDue + ' 道，词汇 ' + d.vocab + '。')
    var active = S.goals.filter(function (g) { return g.status === 'active' }).slice(0, 4)
    if (active.length) {
      lines.push('')
      lines.push('用户自己定的目标（进度已按快照算好）：')
      active.forEach(function (g) {
        var p = (S.gprog && S.gprog[g.id]) || goalProgress(g, S.hist)
        lines.push('- ' + g.title + '：' + fmtMetric(g.metric, p.value) + '/' + fmtMetric(g.metric, g.target)
          + '（' + (p.insuff ? '数据不足' : p.pct + '%') + '，周期 ' + g.startDay + '→' + g.endDay + '）')
      })
    }
    return lines.join('\n')
  }

  function askReview(ctx, root, S) {
    if (!aiReady(ctx)) {
      S.reviewErr = '还没配置 AI：去「设置 → AI 接口」填好后重试。手写周报不需要 AI。'
      render(root, ctx, S); return
    }
    if (S.reviewBusy) return
    S.reviewBusy = true
    S.reviewErr = ''
    render(root, ctx, S)
    var sys = '你是考研学情分析师。用户会给你一份逐日学习快照（日期|时长|任务|错题|待回顾），以及他自己定的目标。'
      + '你的任务不是复述数字，而是**指出趋势与原因假设**，并给能立刻执行的动作；'
      + '如果能判定某个目标达成或注定落空，就直接说，并给出依据数字。'
      + '只输出 JSON，不要 markdown：'
      + '{"verdict":"一句话结论（≤40字，必须引用至少一个具体数字）",'
      + '"trend":"这段时间的真实变化（2-3句，说明升/降/平，并指出是哪几天造成的）",'
      + '"causes":["可能的原因假设，2-3条，每条要能被数据支持或明确标注为猜测"],'
      + '"actions":["接下来 3 天可以马上做的具体动作，2-4 条，每条都要可执行"]}'
      + '严格纪律：数据不足以支撑的判断就说"数据不足"，**不要编造趋势**；'
      + '不要写"加油""坚持"这类空话；actions 不许出现"多复习"这种无法执行的表述。'
    var usr = buildReviewInput(S) + '\n\n请基于以上快照给出这份周报。'
    try {
      ctx.ai.json(sys, usr, { ctx: 'plugin.ai' }).then(function (r) {
        S.reviewBusy = false
        var o = (r && typeof r === 'object') ? r : {}
        if (!o.verdict && !o.trend) {
          S.reviewErr = 'AI 这次没给出可用结果（结构不完整）。可以再点一次，或干脆自己手写一份 —— 手写的往往比生成的准。'
          render(root, ctx, S); return
        }
        var rec = {
          at: Date.now(),
          key: reviewKey(S.hist),
          weekKey: weekKeyOf(dkey()),
          verdict: String(o.verdict || ''),
          trend: String(o.trend || ''),
          causes: asLines(o.causes, 4),
          actions: asLines(o.actions, 4)
        }
        reviewSave(ctx, rec)
        S.review = rec
        render(root, ctx, S)
      }).catch(function (e) {
        S.reviewBusy = false
        S.reviewErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 80)
        render(root, ctx, S)
      })
    } catch (e) {
      S.reviewBusy = false
      S.reviewErr = 'AI 调用异常：' + String((e && e.message) || e).slice(0, 80)
      render(root, ctx, S)
    }
  }

  /** 把 AI 结果转成手写编辑器里的草稿形状（让"先改改再存"走得通） */
  function reviewDraftFrom(r) {
    return {
      id: '', weekKey: r.weekKey || weekKeyOf(dkey()),
      verdict: r.verdict || '', trend: r.trend || '',
      causes: (r.causes || []).join('\n'), actions: (r.actions || []).join('\n')
    }
  }

  /* ══════════════ 16. 导出 / 导入 ══════════════ */

  function reportMD(ctx, S) {
    var ps = progressAll(S)
    var lines = []
    lines.push('# 学习档案')
    lines.push('')
    lines.push('> 生成时间：' + new Date().toLocaleString())
    lines.push('> 目标 ' + S.goals.length + ' 个 · 周报 ' + S.reviews.length + ' 份 · 笔记 ' + S.marks.length
      + ' 条 · 快照 ' + S.hist.length + ' 条')
    lines.push('')
    lines.push('## 当前状态')
    lines.push('')
    lines.push('- 距初试：' + S.snap.left + ' 天')
    lines.push('- 连续打卡：' + S.snap.streak + ' 天')
    lines.push('- 累计记录时长：' + fmtH(S.snap.hours))
    lines.push('- 任务：' + S.snap.done + '/' + S.snap.tasks)
    lines.push('- 错题：' + S.snap.mistakes + ' 条，待回顾 ' + S.snap.due + ' 条')
    lines.push('- 词汇：' + S.snap.vocab)
    lines.push('')

    lines.push('## 目标')
    lines.push('')
    if (!S.goals.length) lines.push('（档案里没有目标）')
    else {
      lines.push('| 目标 | 指标 | 进度 | 时间进度 | 状态 | 周期 |')
      lines.push('|---|---|---|---|---|---|')
      S.goals.forEach(function (g) {
        var p = ps[g.id]
        lines.push('| ' + g.title + ' | ' + METRICS[g.metric].t + ' | '
          + fmtMetric(g.metric, p.value) + '/' + fmtMetric(g.metric, g.target)
          + (p.insuff ? '（数据不足）' : '（' + p.pct + '%）')
          + ' | ' + p.expect + '% | ' + (GSTATUS[g.status] || {}).t + ' | ' + g.startDay + '→' + g.endDay + ' |')
      })
      lines.push('')
      lines.push('进度口径：')
      S.goals.forEach(function (g) {
        lines.push('- **' + g.title + '**：' + ps[g.id].basis)
      })
    }
    lines.push('')

    lines.push('## 周报档案')
    lines.push('')
    if (!S.reviews.length) lines.push('（还没有周报）')
    else {
      S.reviews.slice().sort(function (a, b) { return b.at - a.at }).forEach(function (r) {
        lines.push(reviewMD(r))
      })
    }

    lines.push('## 观察笔记')
    lines.push('')
    if (!S.marks.length) lines.push('（还没有笔记）')
    else {
      S.marks.slice().sort(function (a, b) { return b.createdAt - a.createdAt }).slice(0, 60).forEach(function (m) {
        lines.push('- ' + m.day + ' · ' + m.text + (m.tags.length ? '　#' + m.tags.join(' #') : ''))
      })
      if (S.marks.length > 60) lines.push('')
      if (S.marks.length > 60) lines.push('（只列最近 60 条，共 ' + S.marks.length + ' 条）')
    }
    lines.push('')

    lines.push('## 数据判断')
    lines.push('')
    S.insights.forEach(function (x) { lines.push('- **' + x.title + '**：' + x.body) })
    lines.push('')
    lines.push('## 逐日快照')
    lines.push('')
    lines.push('| 日期 | 累计时长 | 任务 | 错题 | 待回顾 | 词汇 |')
    lines.push('|---|---|---|---|---|---|')
    S.hist.slice().reverse().forEach(function (r) {
      lines.push('| ' + r.day + ' | ' + fmtH(r.hours) + ' | ' + r.done + '/' + r.tasks
        + ' | ' + r.mistakes + ' | ' + r.due + ' | ' + r.vocab + ' |')
    })
    return lines.join('\n')
  }

  function archiveJSON(ctx, S) {
    return JSON.stringify({
      schema: SCHEMA,
      pid: PID,
      version: VERSION,
      exportedAt: new Date().toISOString(),
      goals: S.goals,
      reviews: S.reviews,
      marks: S.marks
    }, null, 2)
  }

  function mergeInto(list, incoming, norm, stamp, res) {
    var by = {}
    var order = []
    list.forEach(function (x) { by[x.id] = x; order.push(x.id) })
    ;(incoming || []).forEach(function (raw) {
      var x = norm(raw)
      if (!x) { res.bad++; return }
      var cur = by[x.id]
      if (!cur) {
        by[x.id] = x
        order.push(x.id)
        res.add++
        return
      }
      /* 备份比本机旧 → 跳过，别让"恢复旧备份"悄悄覆盖今天写的东西 */
      if (num(x[stamp]) < num(cur[stamp])) { res.skip++; return }
      by[x.id] = x
      res.upd++
    })
    return order.map(function (id) { return by[id] })
  }

  function importArchive(ctx, text) {
    var obj = null
    try { obj = JSON.parse(String(text || '')) } catch (e) {
      return { ok: false, msg: '不是合法 JSON：' + String((e && e.message) || e).slice(0, 80) }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, msg: 'JSON 顶层应该是对象（本插件导出的备份就是对象）。' }
    }
    var has = ['goals', 'reviews', 'marks'].filter(function (k) { return Array.isArray(obj[k]) })
    if (!has.length) {
      return { ok: false, msg: '这份 JSON 里没有 goals / reviews / marks 任何一个数组，不像本插件的备份。' }
    }
    var rg = { add: 0, upd: 0, skip: 0, bad: 0 }
    var rr = { add: 0, upd: 0, skip: 0, bad: 0 }
    var rm = { add: 0, upd: 0, skip: 0, bad: 0 }
    if (Array.isArray(obj.goals)) goalsSave(ctx, mergeInto(goalsGet(ctx), obj.goals, normGoal, 'updatedAt', rg))
    if (Array.isArray(obj.reviews)) reviewsSave(ctx, mergeInto(reviewsGet(ctx), obj.reviews, normReview, 'updatedAt', rr))
    if (Array.isArray(obj.marks)) marksSave(ctx, mergeInto(marksGet(ctx), obj.marks, normMark, 'createdAt', rm))

    var parts = []
    if (Array.isArray(obj.goals)) parts.push('目标 新增 ' + rg.add + ' / 覆盖 ' + rg.upd + ' / 跳过 ' + (rg.skip + rg.bad))
    if (Array.isArray(obj.reviews)) parts.push('周报 新增 ' + rr.add + ' / 覆盖 ' + rr.upd + ' / 跳过 ' + (rr.skip + rr.bad))
    if (Array.isArray(obj.marks)) parts.push('笔记 新增 ' + rm.add + ' / 覆盖 ' + rm.upd + ' / 跳过 ' + (rm.skip + rm.bad))
    var total = rg.add + rr.add + rm.add + rg.upd + rr.upd + rm.upd
    var msg = '合并完成：' + parts.join('；') + '。'
      + (total ? '' : '没有新增或覆盖 —— 要么备份是空的，要么本机已有更新的同 id 记录（不会被旧备份盖掉）。')
    return { ok: true, msg: msg }
  }

  /* ══════════════ 17. Shell：状态 / 事件 ══════════════ */

  function stateOf(ctx) {
    var cfg = cfgGet(ctx)
    var hist = historyGet(ctx)
    var snapNow = snap(ctx)
    var v = 'file'
    try { if (ctx && ctx.keep && typeof ctx.keep.get === 'function') v = ctx.keep.get(K_LAST_VIEW) || v } catch (e) { }
    var goals = goalsGet(ctx)
    var reviews = reviewsGet(ctx)
    var marks = marksGet(ctx)
    var drafts = draftAll(ctx)
    var S = {
      cfg: cfg, hist: hist, snap: snapNow,
      series7: seriesOf(hist, 7, 'hours'),
      insights: insightsOf(snapNow, hist, ctx),
      todos: todosOf(snapNow),
      goals: goals, reviews: reviews, marks: marks,
      gprog: {},
      gq: '', gstatus: 'active', gmetric: '', gsort: 'smart',
      rq: '', rsort: 'new', rpin: 'all', revOpen: '',
      mq: '', mtag: '',
      cmpA: '', cmpB: '',
      goalEdit: null, goalErr: '',
      revEdit: null, revErr: '',
      markDraft: drafts.mark || { id: '', day: dkey(), text: '', tags: '' },
      impJson: '', impMsg: '', impOk: false,
      reviewBusy: false, reviewErr: '',
      review: reviewGet(ctx),
      settle: '',
      view: 'file'
    }
    /* 视图：只认白名单里的 key；老版本存过 'overview'/'review'/'audit'，映射到新名字 */
    var alias = { overview: 'file', review: 'reviews', audit: 'config', ask: 'config', terms: 'config' }
    if (alias[v]) v = alias[v]
    S.view = VIEWS.some(function (x) { return x.k === v }) ? v : 'file'

    if (drafts.goal) S.goalEdit = drafts.goal
    if (drafts.review) S.revEdit = drafts.review
    progressAll(S)
    return S
  }

  function persistView(ctx, key) {
    try { if (ctx && ctx.keep && typeof ctx.keep.set === 'function') ctx.keep.set(K_LAST_VIEW, key) } catch (e) { }
  }

  function saveDraft(ctx, S) {
    saveDraftAll(ctx, { goal: S.goalEdit || null, review: S.revEdit || null, mark: S.markDraft || null })
  }

  function resetData(ctx, S) {
    S.goals = goalsGet(ctx)
    S.reviews = reviewsGet(ctx)
    S.marks = marksGet(ctx)
    S.gprog = {}
    progressAll(S)
  }

  function listHTML(ctx, S) {
    if (S.view === 'goals' && !S.goalEdit) return goalsListHTML(ctx, S)
    if (S.view === 'reviews') return reviewsListHTML(ctx, S)
    if (S.view === 'marks') return marksListHTML(ctx, S)
    return ''
  }
  function refreshList(root, ctx, S) {
    var box = root && root.querySelector ? root.querySelector('[data-region="list"]') : null
    if (!box) return false
    box.innerHTML = listHTML(ctx, S)
    return true
  }

  function render(root, ctx, S) {
    if (!root) return
    var header = '<div class="' + NS + 'tabs" role="tablist">'
      + VIEWS.map(function (v) {
        return '<button class="' + NS + 'tab' + (S.view === v.k ? ' on' : '') + '" data-act="tab" data-v="' + v.k + '" role="tab"'
          + ' aria-selected="' + (S.view === v.k ? 'true' : 'false') + '">' + esc(v.t) + '</button>'
      }).join('') + '</div>'
    var undo = undoGet(ctx)
    var bar = undo
      ? '<div class="' + NS + 'undobar"><span>已删除' + esc(undo.label || '') + '（' + esc(undo.at ? new Date(undo.at).toLocaleTimeString().slice(0, 5) : '') + '）</span>'
        + '<span class="' + NS + 'acts" style="margin:0">'
        + '<button class="' + NS + 'btn sm" data-act="undo">撤销删除</button>'
        + '<button class="' + NS + 'btn sm" data-act="undo-clear">知道了</button></span></div>'
      : ''
    var settleBar = S.settle
      ? '<div class="' + NS + 'undobar"><span>' + esc(S.settle) + '</span>'
        + '<button class="' + NS + 'btn sm" data-act="settle-close">知道了</button></div>'
      : ''
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0] || VIEWS[0]
    var body = ''
    try { body = cur.f(ctx, S) } catch (e) {
      body = '<div class="' + NS + 'empty">这个视图渲染失败了：' + esc((e && e.message) || e)
        + '。可以先切到「设置」导出备份，再把这段报错发出来。</div>'
    }
    root.innerHTML = '<div class="' + NS + 'page">' + header + bar + settleBar + body + '</div>'
  }

  /** 行内按钮优先取 data-id；没有就退到 data-v（通用动作，如分页、标签） */
  function idOf(el, value) {
    var t = el
    for (var i = 0; i < 6 && t && t.getAttribute; i++, t = t.parentElement) {
      var id = t.getAttribute('data-id')
      if (id) return id
    }
    return value == null ? '' : String(value)
  }
  function actOf(el) {
    var t = el
    for (var i = 0; i < 6 && t && t.getAttribute; i++, t = t.parentElement) {
      var act = t.getAttribute('data-act')
      if (act) return { act: act, el: t }
    }
    return null
  }
  function roleOf(el) {
    var t = el
    for (var i = 0; i < 6 && t && t.getAttribute; i++, t = t.parentElement) {
      var r = t.getAttribute('data-role')
      if (r) return { role: r, el: t }
    }
    return null
  }

  function saveGoal(ctx, S, root, again) {
    var d = S.goalEdit
    if (!d) return
    var title = flat(d.title)
    if (!title) { S.goalErr = '标题不能空 —— 写成一句能判定的话，例："本周专注 10 小时"。'; render(root, ctx, S); return }
    var target = num(d.target, 0)
    if (target <= 0) { S.goalErr = '目标值要大于 0，否则算不出达成率。'; render(root, ctx, S); return }
    if (!isDay(d.startDay) || !isDay(d.endDay)) { S.goalErr = '起止日期不合法，请重新选。'; render(root, ctx, S); return }
    if (d.endDay < d.startDay) { S.goalErr = '截止日不能早于起始日。'; render(root, ctx, S); return }

    var list = goalsGet(ctx)
    var idx = -1
    list.forEach(function (g, i) { if (d.id && g.id === d.id) idx = i })
    var now = Date.now()
    if (idx >= 0) {
      var old = list[idx]
      var g = normGoal({
        id: old.id, title: title, metric: d.metric, target: target, period: d.period,
        startDay: d.startDay, endDay: d.endDay, note: d.note, progress: d.progress,
        status: old.status, createdAt: old.createdAt, updatedAt: now, doneAt: old.doneAt
      })
      list[idx] = g
      goalsSave(ctx, list)
      S.gstatus = g.status
      toast(ctx, '目标已更新', 'success')
    } else {
      var ng = normGoal({
        id: '', title: title, metric: d.metric, target: target, period: d.period,
        startDay: d.startDay, endDay: d.endDay, note: d.note, progress: 0,
        status: 'active', createdAt: now, updatedAt: now
      })
      list.unshift(ng)
      goalsSave(ctx, list)
      S.gstatus = 'active'
      toast(ctx, '目标已建立，进度会按快照自动算', 'success')
    }
    S.goalErr = ''
    S.gq = ''
    S.pg_goals = 0
    if (again) {
      S.goalEdit = goalDraftFor(ctx, '')
      saveDraft(ctx, S)
    } else {
      S.goalEdit = null
      saveDraft(ctx, S)
    }
    resetData(ctx, S)
    render(root, ctx, S)
  }

  function saveReview(ctx, S, root) {
    var d = S.revEdit
    if (!d) return
    var verdict = flat(d.verdict)
    if (!verdict) { S.revErr = '结论不能空。哪怕只写一句"这周基本在补数学"，也比空白有用。'; render(root, ctx, S); return }
    var wk = String(d.weekKey || '').trim()
    if (!/^\d{4}-W\d{2}$/.test(wk)) wk = weekKeyOf(dkey())
    var list = reviewsGet(ctx)
    var idx = -1
    list.forEach(function (r, i) { if (d.id && r.id === d.id) idx = i })
    var now = Date.now()
    if (idx >= 0) {
      var old = list[idx]
      var r = normReview({
        id: old.id, at: old.at, weekKey: wk, verdict: verdict, trend: d.trend,
        causes: d.causes, actions: d.actions, source: old.source, pinned: old.pinned,
        updatedAt: now
      })
      list[idx] = r
      reviewsSave(ctx, list)
      toast(ctx, '周报已更新', 'success')
    } else {
      var nr = normReview({
        id: '', at: now, weekKey: wk, verdict: verdict, trend: d.trend,
        causes: d.causes, actions: d.actions, source: 'manual', pinned: false, updatedAt: now
      })
      list.unshift(nr)
      reviewsSave(ctx, list)
      toast(ctx, '已存入档案', 'success')
    }
    S.revErr = ''
    S.revEdit = null
    saveDraft(ctx, S)
    resetData(ctx, S)
    render(root, ctx, S)
  }

  function saveMark(ctx, S, root) {
    var d = S.markDraft || {}
    var text = String(d.text == null ? '' : d.text).trim()
    if (!text) { toast(ctx, '先写点什么再存 —— 空笔记存进去没有意义', 'warn'); return }
    var list = marksGet(ctx)
    var idx = -1
    list.forEach(function (m, i) { if (d.id && m.id === d.id) idx = i })
    var day = isDay(d.day) ? d.day : dkey()
    if (idx >= 0) {
      var old = list[idx]
      list[idx] = normMark({ id: old.id, day: day, text: text, tags: d.tags, createdAt: old.createdAt })
      marksSave(ctx, list)
      toast(ctx, '笔记已更新', 'success')
    } else {
      list.unshift(normMark({ id: '', day: day, text: text, tags: d.tags, createdAt: Date.now() }))
      marksSave(ctx, list)
      toast(ctx, '已记进时间线', 'success')
    }
    S.markDraft = { id: '', day: dkey(), text: '', tags: '' }
    saveDraft(ctx, S)
    resetData(ctx, S)
    render(root, ctx, S)
  }

  function doAct(ctx, S, root, act, value, el) {
    if (act === 'tab' && VIEWS.some(function (x) { return x.k === value })) {
      S.view = value
      persistView(ctx, value)
      render(root, ctx, S)
      return
    }
    if (act === 'days') {
      S.cfg = cfgSet(ctx, { days: num(value, 14) })
      render(root, ctx, S)
      return
    }
    if (act === 'record' || act === 'record-force') {
      S.hist = recordToday(ctx, act === 'record-force')
      S.snap = snap(ctx)
      S.series7 = seriesOf(S.hist, 7, 'hours')
      S.insights = insightsOf(S.snap, S.hist, ctx)
      resetData(ctx, S)
      toast(ctx, '已记录今天的快照', 'success')
      render(root, ctx, S)
      return
    }

    /* ── 导出 ── */
    if (act === 'export-json') {
      try {
        ctx.api.download('学习档案_备份_' + dkey() + '.json', archiveJSON(ctx, S), 'application/json')
        toast(ctx, '备份已导出（目标+周报+笔记）', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'export-history') {
      try {
        ctx.api.download('学习洞察_快照_' + dkey() + '.json', JSON.stringify(S.hist, null, 2), 'application/json')
        toast(ctx, '已导出 ' + S.hist.length + ' 条快照', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'export-md') {
      try {
        ctx.api.download('学习档案_报告_' + dkey() + '.md', reportMD(ctx, S), 'text/markdown;charset=utf-8')
        toast(ctx, '报告已导出', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'export-reviews') {
      if (!S.reviews.length) { toast(ctx, '档案里还没有周报可导出', 'warn'); return }
      var txt = ['# 周报档案', '', '> 导出时间：' + new Date().toLocaleString(), ''].concat(
        S.reviews.slice().sort(function (a, b) { return b.at - a.at }).map(reviewMD)
      ).join('\n')
      try {
        ctx.api.download('学习档案_周报_' + dkey() + '.md', txt, 'text/markdown;charset=utf-8')
        toast(ctx, '已导出 ' + S.reviews.length + ' 份周报', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'r-export') {
      var one = findReview(ctx, idOf(el, value))
      if (!one) return
      try {
        ctx.api.download('周报_' + one.weekKey + '.md', reviewMD(one), 'text/markdown;charset=utf-8')
        toast(ctx, '这份周报已导出', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'clear-history') {
      askConfirm(ctx, '清空 ' + S.hist.length + ' 条历史快照？',
        '快照是目标进度与趋势的唯一证据，清掉之后所有目标都会变成"数据不足"，且不能撤销。'
        + '目标/周报/笔记不受影响。建议先导出快照 JSON。',
        function () {
          S.hist = historySave(ctx, [])
          S.series7 = seriesOf(S.hist, 7, 'hours')
          S.insights = insightsOf(S.snap, S.hist, ctx)
          resetData(ctx, S)
          toast(ctx, '历史已清空', 'info')
          render(root, ctx, S)
        })
      return
    }
    if (act === 'clear-archive') {
      askConfirm(ctx, '清空档案里的目标、周报、笔记？',
        '共 ' + S.goals.length + ' 个目标 / ' + S.reviews.length + ' 份周报 / ' + S.marks.length + ' 条笔记，'
        + '不能撤销。快照与站内数据不受影响。建议先导出 JSON 备份。',
        function () {
          goalsSave(ctx, [])
          reviewsSave(ctx, [])
          marksSave(ctx, [])
          S.goalEdit = null
          S.revEdit = null
          S.markDraft = { id: '', day: dkey(), text: '', tags: '' }
          saveDraft(ctx, S)
          undoClear(ctx)
          resetData(ctx, S)
          toast(ctx, '档案已清空（快照保留）', 'info')
          render(root, ctx, S)
        })
      return
    }

    /* ── 设置 ── */
    if (act === 'cfg-auto' || act === 'cfg-focus' || act === 'cfg-panel') {
      var key = act === 'cfg-auto' ? 'autoRecord' : act === 'cfg-focus' ? 'focusOnDue' : 'showPanel'
      var patch = {}
      patch[key] = !S.cfg[key]
      S.cfg = cfgSet(ctx, patch)
      render(root, ctx, S)
      return
    }

    /* ── 撤销 ── */
    if (act === 'undo') {
      var n = undoApply(ctx)
      resetData(ctx, S)
      toast(ctx, n ? '已撤销，恢复了 ' + n + ' 条' : '没有可恢复的内容', n ? 'success' : 'warn')
      render(root, ctx, S)
      return
    }
    if (act === 'undo-clear') {
      undoClear(ctx)
      render(root, ctx, S)
      return
    }
    if (act === 'settle-close') {
      S.settle = ''
      render(root, ctx, S)
      return
    }

    /* ── 导入 ── */
    if (act === 'imp-run') {
      var r = importArchive(ctx, S.impJson)
      S.impMsg = r.msg
      S.impOk = !!r.ok
      if (r.ok) {
        S.impJson = ''
        resetData(ctx, S)
        toast(ctx, '合并完成', 'success')
      } else {
        toast(ctx, '合并失败：看输入框下面的说明', 'danger')
      }
      render(root, ctx, S)
      return
    }
    if (act === 'imp-clear') {
      S.impJson = ''
      S.impMsg = ''
      render(root, ctx, S)
      return
    }

    /* ── 目标 ── */
    if (act === 'g-new') {
      if (!S.goalEdit || S.goalEdit.id) S.goalEdit = goalDraftFor(ctx, '')
      S.goalErr = ''
      S.view = 'goals'
      persistView(ctx, 'goals')
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'g-edit') {
      var gid = idOf(el, value)
      var g = findGoal(ctx, gid)
      if (!g) { toast(ctx, '这条目标已经不在了（可能刚被删或合并覆盖）', 'warn'); resetData(ctx, S); render(root, ctx, S); return }
      S.goalEdit = goalDraftFor(ctx, gid)
      S.goalErr = ''
      S.view = 'goals'
      persistView(ctx, 'goals')
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'g-save') { saveGoal(ctx, S, root, false); return }
    if (act === 'g-save-new') { saveGoal(ctx, S, root, true); return }
    if (act === 'g-cancel') {
      S.goalEdit = null
      S.goalErr = ''
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'g-done' || act === 'g-arch' || act === 'g-reopen') {
      var gid2 = idOf(el, value)
      var list = goalsGet(ctx)
      var hit = -1
      list.forEach(function (x, i) { if (x.id === gid2) hit = i })
      if (hit < 0) return
      if (act === 'g-done') { list[hit].status = 'done'; list[hit].doneAt = Date.now() }
      else if (act === 'g-arch') list[hit].status = 'archived'
      else { list[hit].status = 'active'; delete list[hit].doneAt }
      list[hit].updatedAt = Date.now()
      goalsSave(ctx, list)
      if (S.goalEdit && S.goalEdit.id === gid2 && act !== 'g-done') S.goalEdit = null
      resetData(ctx, S)
      toast(ctx, act === 'g-done' ? '已标记达成' : act === 'g-arch' ? '已归档，可在「已归档」里回看' : '已退回进行中', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'g-del') {
      var gid3 = idOf(el, value)
      var target = findGoal(ctx, gid3)
      if (!target) return
      askConfirm(ctx, '删除目标「' + trunc(target.title, 20) + '」？',
        '只删这个目标和它的进度记录；快照、周报、笔记都不受影响。删除后可以点提示条撤销。',
        function () {
          var arr = goalsGet(ctx).filter(function (x) { return x.id !== gid3 })
          goalsSave(ctx, arr)
          undoSet(ctx, 'goal', [target], '目标「' + trunc(target.title, 18) + '」')
          if (S.goalEdit && S.goalEdit.id === gid3) S.goalEdit = null
          saveDraft(ctx, S)
          resetData(ctx, S)
          toast(ctx, '已删除，可撤销', 'info')
          render(root, ctx, S)
        })
      return
    }

    /* ── 周报 ── */
    if (act === 'r-ai') { askReview(ctx, root, S); return }
    if (act === 'r-new') {
      if (!S.revEdit) S.revEdit = { id: '', weekKey: weekKeyOf(dkey()), verdict: '', trend: '', causes: '', actions: '' }
      S.revErr = ''
      S.view = 'reviews'
      persistView(ctx, 'reviews')
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'r-edit' || act === 'r-edit-ai') {
      if (act === 'r-edit-ai') {
        var c = S.review
        if (!c) return
        S.revEdit = reviewDraftFrom(c)
      } else {
        var rid = idOf(el, value)
        var rev = findReview(ctx, rid)
        if (!rev) { toast(ctx, '这份周报已经不在了', 'warn'); resetData(ctx, S); render(root, ctx, S); return }
        S.revEdit = {
          id: rev.id, weekKey: rev.weekKey, verdict: rev.verdict, trend: rev.trend,
          causes: rev.causes.join('\n'), actions: rev.actions.join('\n')
        }
      }
      S.revErr = ''
      S.view = 'reviews'
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'r-save') {
      saveReview(ctx, S, root)
      if (!S.revEdit && S.review) { reviewSave(ctx, null); S.review = null; render(root, ctx, S) }
      return
    }
    if (act === 'r-cancel') {
      S.revEdit = null
      S.revErr = ''
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'r-archive-ai') {
      var ai = S.review
      if (!ai) return
      var rlist = reviewsGet(ctx)
      rlist.unshift(normReview({
        id: '', at: ai.at || Date.now(), weekKey: ai.weekKey || weekKeyOf(dkey()),
        verdict: ai.verdict, trend: ai.trend, causes: ai.causes, actions: ai.actions,
        source: 'ai', pinned: false, updatedAt: Date.now()
      }))
      reviewsSave(ctx, rlist)
      reviewSave(ctx, null)
      S.review = null
      resetData(ctx, S)
      toast(ctx, '已存入档案', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'r-discard-ai') {
      askConfirm(ctx, '丢弃这份 AI 周报？', '它还没存进档案，丢弃后需要重新生成（会再花一次调用）。',
        function () {
          reviewSave(ctx, null)
          S.review = null
          render(root, ctx, S)
        })
      return
    }
    if (act === 'r-open') {
      var oid = idOf(el, value)
      S.revOpen = S.revOpen === oid ? '' : oid
      render(root, ctx, S)
      return
    }
    if (act === 'r-pin') {
      var pid = idOf(el, value)
      var rl = reviewsGet(ctx)
      var ph = -1
      rl.forEach(function (x, i) { if (x.id === pid) ph = i })
      if (ph < 0) return
      rl[ph].pinned = !rl[ph].pinned
      rl[ph].updatedAt = Date.now()
      reviewsSave(ctx, rl)
      resetData(ctx, S)
      toast(ctx, rl[ph].pinned ? '已置顶（总览也会显示这一份）' : '已取消置顶', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'r-pick') {
      var pk = idOf(el, value)
      var slot = value === 'a' || value === 'b' ? value : 'a'
      /* data-id 才是实体 id；data-v 只承载 a/b */
      var pickId = ''
      var t2 = el
      for (var k = 0; k < 6 && t2 && t2.getAttribute; k++, t2 = t2.parentElement) {
        var did = t2.getAttribute('data-id')
        if (did) { pickId = did; break }
      }
      if (!pickId) return
      if (slot === 'a') S.cmpA = S.cmpA === pickId ? '' : pickId
      else S.cmpB = S.cmpB === pickId ? '' : pickId
      render(root, ctx, S)
      return
    }
    if (act === 'r-cmp-clear') {
      S.cmpA = ''
      S.cmpB = ''
      render(root, ctx, S)
      return
    }
    if (act === 'r-del') {
      var did2 = idOf(el, value)
      var del = findReview(ctx, did2)
      if (!del) return
      askConfirm(ctx, '删除 ' + del.weekKey + ' 这份周报？',
        '只删档案里这一份，快照不受影响。删除后可以点提示条撤销。',
        function () {
          reviewsSave(ctx, reviewsGet(ctx).filter(function (x) { return x.id !== did2 }))
          undoSet(ctx, 'review', [del], '周报 ' + del.weekKey)
          if (S.revEdit && S.revEdit.id === did2) S.revEdit = null
          if (S.cmpA === did2) S.cmpA = ''
          if (S.cmpB === did2) S.cmpB = ''
          if (S.revOpen === did2) S.revOpen = ''
          saveDraft(ctx, S)
          resetData(ctx, S)
          toast(ctx, '已删除，可撤销', 'info')
          render(root, ctx, S)
        })
      return
    }

    /* ── 笔记 ── */
    if (act === 'm-save') { saveMark(ctx, S, root); return }
    if (act === 'm-edit') {
      var mid = idOf(el, value)
      var mk = findMark(ctx, mid)
      if (!mk) { toast(ctx, '这条笔记已经不在了', 'warn'); resetData(ctx, S); render(root, ctx, S); return }
      S.markDraft = { id: mk.id, day: mk.day, text: mk.text, tags: mk.tags.join(', ') }
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'm-cancel') {
      S.markDraft = { id: '', day: dkey(), text: '', tags: '' }
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'm-del') {
      var mid2 = idOf(el, value)
      var dm = findMark(ctx, mid2)
      if (!dm) return
      askConfirm(ctx, '删除这条笔记？', esc(trunc(dm.text, 60)) + '<br>删除后可以点提示条撤销。',
        function () {
          marksSave(ctx, marksGet(ctx).filter(function (x) { return x.id !== mid2 }))
          undoSet(ctx, 'mark', [dm], '笔记「' + trunc(dm.text, 16) + '」')
          if (S.markDraft && S.markDraft.id === mid2) S.markDraft = { id: '', day: dkey(), text: '', tags: '' }
          saveDraft(ctx, S)
          resetData(ctx, S)
          toast(ctx, '已删除，可撤销', 'info')
          render(root, ctx, S)
        })
      return
    }
    if (act === 'm-tag') {
      S.mtag = S.mtag === String(value || '') ? '' : String(value || '')
      S.pg_marks = 0
      render(root, ctx, S)
      return
    }

    /* ── 分页 ── */
    if (act === 'pg') {
      var parts = String(value || '').split(':')
      var k2 = parts[0]
      if (PAGE_DEF[k2]) {
        S['pg_' + k2] = Math.max(0, num(parts[1], 0))
        var box = root.querySelector('[data-region="list"]')
        if (box) box.innerHTML = listHTML(ctx, S)
      }
      return
    }

    if (act === 'goto') {
      var map = { 'go-mistakes': 'mistakes', 'go-photo': 'photomistake', 'go-tasks': 'scheduler', 'go-focus': 'focus' }
      var target2 = map[value]
      if (!target2) return
      try { if (ctx.api && ctx.api.goTool) ctx.api.goTool(target2); else if (window.App) window.App.go(target2) } catch (e) { }
      return
    }
  }

  /* ── 输入（不整页重绘；搜索只换列表区域，光标不丢） ── */
  function onInput(ctx, S, root, ev) {
    var t = ev.target
    if (!t || !t.getAttribute) return
    var rr = roleOf(t)
    if (!rr) return
    var role = rr.role
    var val = t.value

    if (role === 'q-goals') { S.gq = val; S.pg_goals = 0; refreshList(root, ctx, S); return }
    if (role === 'q-reviews') { S.rq = val; S.pg_reviews = 0; refreshList(root, ctx, S); return }
    if (role === 'q-marks') { S.mq = val; S.pg_marks = 0; refreshList(root, ctx, S); return }

    if (role === 'mark-text' || role === 'mark-tags' || role === 'mark-day') {
      S.markDraft = S.markDraft || { id: '', day: dkey(), text: '', tags: '' }
      if (role === 'mark-text') S.markDraft.text = val
      else if (role === 'mark-tags') S.markDraft.tags = val
      else S.markDraft.day = val
      saveDraft(ctx, S)
      if (role === 'mark-text') {
        var cnt = root.querySelector('[data-role="mark-count"]')
        if (cnt) cnt.textContent = String(val || '').length + ' 字'
      }
      return
    }

    if (role === 'rev-verdict' || role === 'rev-trend' || role === 'rev-causes' || role === 'rev-actions' || role === 'rev-week') {
      if (!S.revEdit) return
      if (role === 'rev-verdict') S.revEdit.verdict = val
      else if (role === 'rev-trend') S.revEdit.trend = val
      else if (role === 'rev-causes') S.revEdit.causes = val
      else if (role === 'rev-actions') S.revEdit.actions = val
      else S.revEdit.weekKey = val
      saveDraft(ctx, S)
      return
    }

    if (role === 'g-title' || role === 'g-target' || role === 'g-note' || role === 'g-start' || role === 'g-end') {
      if (!S.goalEdit) return
      if (role === 'g-title') S.goalEdit.title = val
      else if (role === 'g-target') S.goalEdit.target = num(val, 0)
      else if (role === 'g-note') S.goalEdit.note = val
      else if (role === 'g-start') S.goalEdit.startDay = val
      else S.goalEdit.endDay = val
      saveDraft(ctx, S)
      var box = root.querySelector('[data-region="gprev"]')
      if (box) box.innerHTML = goalPreviewHTML(S)
      return
    }

    if (role === 'imp-json') { S.impJson = val; return }
  }

  /* ── 变更（select / date / number 提交时） ── */
  function onChange(ctx, S, root, ev) {
    var t = ev.target
    if (!t || !t.getAttribute) return
    var act = t.getAttribute('data-act')
    if (!act) {
      var rr = roleOf(t)
      if (rr && (rr.role === 'g-start' || rr.role === 'g-end')) {
        if (S.goalEdit) {
          if (rr.role === 'g-start') S.goalEdit.startDay = t.value
          else S.goalEdit.endDay = t.value
          saveDraft(ctx, S)
          render(root, ctx, S)
        }
      }
      return
    }

    if (act === 'cfg-days') {
      S.cfg = cfgSet(ctx, { days: num(t.value, 14) })
      render(root, ctx, S)
      return
    }
    if (act === 'cfg-warn') {
      S.cfg = cfgSet(ctx, { warnLowHours: clamp(t.value, 0, 12, 1.5) })
      S.insights = insightsOf(S.snap, S.hist, ctx)
      render(root, ctx, S)
      return
    }
    if (act === 'f-gstatus') { S.gstatus = t.value || 'active'; S.pg_goals = 0; refreshList(root, ctx, S); return }
    if (act === 'f-gmetric') { S.gmetric = t.value || ''; S.pg_goals = 0; refreshList(root, ctx, S); return }
    if (act === 'f-gsort') { S.gsort = t.value || 'smart'; S.pg_goals = 0; refreshList(root, ctx, S); return }
    if (act === 'f-rpin') { S.rpin = t.value || 'all'; S.pg_reviews = 0; refreshList(root, ctx, S); return }
    if (act === 'f-rsort') { S.rsort = t.value || 'new'; S.pg_reviews = 0; refreshList(root, ctx, S); return }

    if (act === 'g-metric') {
      if (!S.goalEdit) return
      S.goalEdit.metric = t.value
      /* 换指标时目标值给一个该指标的默认量级，避免"时长 10"被当成"任务 10 项" */
      if (!num(S.goalEdit.target, 0)) S.goalEdit.target = METRICS[t.value].def
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'g-period') {
      if (!S.goalEdit) return
      S.goalEdit.period = t.value
      if (t.value !== 'custom') {
        var r = periodRange(t.value, dkey())
        S.goalEdit.startDay = r.start
        S.goalEdit.endDay = r.end
      }
      saveDraft(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'g-progress') {
      var ids = idOf(t, '')
      var list = goalsGet(ctx)
      var hit = -1
      list.forEach(function (g, i) { if (g.id === ids) hit = i })
      if (hit < 0) return
      list[hit].progress = Math.max(0, num(t.value, 0))
      list[hit].updatedAt = Date.now()
      goalsSave(ctx, list)
      resetData(ctx, S)
      toast(ctx, '进度已登记', 'success')
      render(root, ctx, S)
      return
    }
  }

  /* ── 快捷键：Ctrl/Cmd+Enter 保存当前编辑器 ── */
  function onKey(ctx, S, root, ev) {
    if (!(ev.ctrlKey || ev.metaKey) || ev.key !== 'Enter') return
    if (S.goalEdit) { ev.preventDefault(); saveGoal(ctx, S, root, false); return }
    if (S.revEdit) { ev.preventDefault(); saveReview(ctx, S, root); return }
    var t = ev.target
    var rr = t && t.getAttribute ? roleOf(t) : null
    if (rr && (rr.role === 'mark-text' || rr.role === 'mark-tags')) { ev.preventDefault(); saveMark(ctx, S, root) }
  }

  function mount(el, ctx) {
    style(ctx)
    try { cleanupLegacyDraft(ctx) } catch (e) { }
    if (el && typeof el.__ipCleanup === 'function') {
      try { el.__ipCleanup() } catch (e) { }
      el.__ipCleanup = null
    }
    if (cfgGet(ctx).autoRecord) recordToday(ctx, false)
    var settle = { done: 0, archived: 0, changed: false }
    try { settle = autoSettle(ctx) } catch (e) { }
    var S = stateOf(ctx)
    if (settle.changed) {
      S.settle = '这次打开时自动结算：' + [settle.done ? settle.done + ' 个目标按数据标为达成' : '',
        settle.archived ? settle.archived + ' 个过期目标归了档' : ''].filter(function (x) { return !!x }).join('，')
        + '。都是状态变更，内容一个没动；不认同可以在目标页「退回进行中」。'
    }
    resetData(ctx, S)
    render(el, ctx, S)

    if (el.__ipBound) return function () { el.innerHTML = '' }
    el.__ipBound = true


    var onClick = function (ev) {
      var tag = String((ev.target && ev.target.tagName) || '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      var hit = actOf(ev.target)
      if (!hit) return
      ev.preventDefault()
      var value = hit.el.getAttribute('data-v')
      doAct(ctx, S, el, hit.act, value, hit.el)
    }
    var onIn = function (ev) { onInput(ctx, S, el, ev) }
    var onCh = function (ev) { onChange(ctx, S, el, ev) }
    var onKd = function (ev) { onKey(ctx, S, el, ev) }
    el.addEventListener('click', onClick)
    el.addEventListener('input', onIn)
    el.addEventListener('change', onCh)
    el.addEventListener('keydown', onKd)
    var cleanup = function () {
      el.removeEventListener('click', onClick)
      el.removeEventListener('input', onIn)
      el.removeEventListener('change', onCh)
      el.removeEventListener('keydown', onKd)
      el.__ipBound = false
      el.__ipCleanup = null
      el.innerHTML = ''
    }
    el.__ipCleanup = cleanup
    return cleanup
  }

  /* ══════════════ 18. 面板 / 主 tab ══════════════ */

  function panel(ctx) {
    style(ctx)
    if (!cfgGet(ctx).showPanel) return ''
    var d = snap(ctx)
    var hist = historyGet(ctx)
    var s7 = seriesOf(hist, 7, 'hours')
    var spark = s7.map(function (x) {
      return '<i style="height:' + Math.max(2, Math.min(28, Math.round(x.v * 8))) + 'px"></i>'
    }).join('')
    var goals = goalsGet(ctx)
    var active = goals.filter(function (g) { return g.status === 'active' })
    active.sort(function (a, b) { return String(a.endDay).localeCompare(String(b.endDay)) })
    var top = active[0] || null
    var topP = top ? goalProgress(top, hist) : null
    return '<div class="' + NS + 'panel">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">'
      + '<span>' + I('target', '档') + ' 学习档案</span>'
      + '<span class="muted-sm" style="font-size:11px">距考 ' + d.left + ' 天</span></div>'
      + '<div class="' + NS + 'g"><div><b>' + active.length + '</b><span>进行中目标</span></div>'
      + '<div><b>' + (topP && !topP.insuff ? topP.pct + '%' : '—') + '</b><span>首要目标</span></div>'
      + '<div><b>' + d.due + '</b><span>待回顾题</span></div></div>'
      + (top ? '<div class="muted-sm" style="font-size:11px;margin-top:5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'
        + esc(top.title) + (topP && !topP.insuff ? ' · ' + topP.pct + '%' : ' · 数据不足') + '</div>' : '')
      + '<div class="' + NS + 'spark">' + spark + '</div>'
      + '</div>'
  }

  function maintab(ctx, el) {
    style(ctx)
    if (cfgGet(ctx).autoRecord) recordToday(ctx, false)
    var S = stateOf(ctx)
    var ps = progressAll(S)
    var active = S.goals.filter(function (g) { return g.status === 'active' })
    active.sort(function (a, b) { return String(a.endDay).localeCompare(String(b.endDay)) })
    var top = active[0] || null
    var topP = top ? ps[top.id] : null
    el.innerHTML = '<div class="card"><div class="card-title">' + I('target', '档') + ' 学习档案（插件主 tab）</div>'
      + '<div class="' + NS + 'kpis" style="grid-template-columns:repeat(4,minmax(0,1fr))">'
      + [['进行中目标', active.length + ' 个'], ['周报档案', S.reviews.length + ' 份'],
        ['观察笔记', S.marks.length + ' 条'], ['快照', S.hist.length + ' 条']].map(function (x) {
        return '<div class="' + NS + 'kpi"><b>' + esc(x[1]) + '</b><span>' + esc(x[0]) + '</span></div>'
      }).join('') + '</div>'
      + (top ? '<div style="margin-top:9px">'
        + '<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px">'
        + '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(top.title) + '</span>'
        + '<b style="white-space:nowrap">' + esc(fmtMetric(top.metric, topP.value)) + '/' + esc(fmtMetric(top.metric, top.target)) + '</b></div>'
        + progressBar(topP, top)
        + '<div class="' + NS + 'mini">' + esc(judgeMeta(top, topP).t) + ' · ' + esc(topP.basis) + '</div></div>'
        : '<div class="' + NS + 'empty" style="margin-top:9px">还没有进行中的目标。去插件页「目标」新建一个 —— 进度按快照自动算。</div>')
      + '<div style="margin-top:9px">' + S.insights.slice(0, 2).map(function (x) {
        return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>' + esc(x.body) + '</div></div>'
      }).join('') + '</div>'
      + '<div class="muted-sm" style="font-size:11.5px;margin-top:8px">本 tab 由「学习档案」插件注册 —— 底部导航扩展，卸载即消失。目标/周报/笔记的完整管理在插件页。</div></div>'
  }

  /* ══════════════ 19. 注册 ══════════════ */

  var api = {
    id: PID,
    name: '学习档案',
    version: VERSION,
    author: '内置',
    desc: '给学习记录一个能长期住的地方：目标（进度按快照自动算）、周报档案（AI 或手写，可置顶可对比）、观察笔记（时间线+标签）。'
      + '配 JSON 备份回环与 Markdown 报告；当前值仍现读站内 Store，教练可查同一份数据。',
    tools: [{
      id: 'insight-page', title: '学习档案', icon: '' + I('target', '档') + '',
      mount: function (el, ctx) { return mount(el, ctx) }
    }],
    init: function (ctx) {
      /* 只补快照，不做结算：状态变更要让用户在页面上看见并知道原因（见 mount 里的提示条） */
      try { if (cfgGet(ctx).autoRecord) recordToday(ctx, false) } catch (e) { }
    },
    shortcuts: [
      { key: 'alt+i', label: '打开学习档案', run: function (ctx) {
        try { if (ctx && ctx.api && ctx.api.goTool) ctx.api.goTool('insight-page') } catch (e) { }
      } },
    ],
    panels: [{
      id: 'ip-today', title: '学习档案', icon: '' + I('target', '档') + '', width: 320, height: 210,
      render: panel
    }],
    config: [
      { key: 'days', label: '趋势默认天数', type: 'select', default: '14', options: ['7', '14', '30'] },
      { key: 'autoRecord', label: '每天自动记录快照', type: 'bool', default: true },
      { key: 'warnLowHours', label: '低时长提醒阈值（小时）', type: 'number', default: 1.5 },
      { key: 'focusOnDue', label: '待办优先考虑错题', type: 'bool', default: true },
      { key: 'showPanel', label: '显示常驻面板', type: 'bool', default: true },
    ],
    hooks: {
      /* 本页本来就现读 Store，hooks 里只补"当天还没有快照"这一条，保证趋势不断档 */
      focusDone: function (ctx) { try { if (cfgGet(ctx).autoRecord) recordToday(ctx, false) } catch (e) { } },
      taskDone: function (ctx) { try { if (cfgGet(ctx).autoRecord) recordToday(ctx, false) } catch (e) { } },
    },
    queries: [
      /* 【原样】focusWeek：key / label / 算法都不变 */
      {
        key: 'focusWeek', label: '本周专注',
        run: function (ctx) {
          var s = ctx.Store.get()
          var mins = 0
          Object.keys(s.studyHours || {}).forEach(function (k) { mins += s.studyHours[k] * 60 })
          return '本周累计学习 ' + Math.round(mins / 60 * 10) / 10 + ' 小时'
        }
      },
      { key: 'ip-todo', label: '接下来该做什么', run: function (ctx) {
        var d = snap(ctx)
        var t = todosOf(d)
        if (!t.length) return '当前各页待办都清完了，不需要新的任务建议。'
        return '当前最该做的三件事：' + t.slice(0, 3).map(function (x, i) {
          return (i + 1) + '）' + x.title + '（' + x.detail + '）'
        }).join('；') + '。距考研 ' + d.left + ' 天。'
      } },
      { key: 'ip-streak', label: '连续打卡与单词量', run: function (ctx) {
        var d = snap(ctx)
        return '已连续打卡 ' + d.streak + ' 天，词汇库 ' + d.vocab + ' 词；当前记录的学习时长 '
          + fmtH(d.hours) + '。'
      } },
      { key: 'ip-trend', label: '学习趋势判断', run: function (ctx) {
        var h = historyGet(ctx)
        if (h.length < 3) return '历史快照只有 ' + h.length + ' 条，还不足以判断趋势（至少 3 天）。'
        var st = statsOf(seriesOf(h, 7, 'hours'))
        var direction = st.trend === 'up' ? '在回升' : st.trend === 'down' ? '在下降' : '基本持平'
        return '近 7 天日均 ' + fmtH(st.avg) + '，' + direction + '（与前半段相比 '
          + (st.delta >= 0 ? '+' : '-') + fmtH(Math.abs(st.delta)) + '）。最高一天 ' + fmtH(st.max) + '。'
      } },
      { key: 'ip-insights', label: '学习洞察的关键判断', run: function (ctx) {
        var d = snap(ctx), h = historyGet(ctx)
        return insightsOf(d, h, ctx).map(function (x) { return x.title + '：' + x.body }).join('\n')
      } },
      { key: 'ip-goal', label: '本周目标达成率', run: function (ctx) {
        var goals = goalsGet(ctx)
        var hist = historyGet(ctx)
        var today = dkey()
        var wk = weekRange(today)
        var mine = goals.filter(function (g) {
          return g.status === 'active' && !(g.endDay < wk.start || g.startDay > wk.end)
        })
        if (mine.length) {
          return '档案里本周有 ' + mine.length + ' 个目标：' + mine.map(function (g) {
            var p = goalProgress(g, hist)
            return g.title + ' ' + fmtMetric(g.metric, p.value) + '/' + fmtMetric(g.metric, g.target)
              + (p.insuff ? '（数据不足，不算百分比）' : '（' + p.pct + '%，时间走了 ' + p.expect + '%）')
          }).join('；') + '。'
        }
        /* 档案里没定目标 → 退回 v2 的老口径，避免老提示词拿到空结果 */
        var c = cfgGet(ctx), d = snap(ctx)
        var w = statsOf(seriesOf(hist, 7, 'hours'))
        var hp = c.goalHours > 0 ? Math.round(w.sum / c.goalHours * 100) : 0
        var tp = c.goalTasks > 0 ? Math.round(d.done / c.goalTasks * 100) : 0
        return '档案里还没有本周目标，按旧口径：专注 ' + fmtH(w.sum) + '/' + fmtH(c.goalHours)
          + '（' + Math.min(100, hp) + '%），任务 ' + d.done + '/' + c.goalTasks + '（' + Math.min(100, tp) + '%）。'
          + '建议去插件页「目标」定一个，之后这里会按快照报真实进度。'
      } },
      { key: 'ip-file', label: '学习档案里有什么', run: function (ctx) {
        var goals = goalsGet(ctx), reviews = reviewsGet(ctx), marks = marksGet(ctx)
        var active = goals.filter(function (g) { return g.status === 'active' })
        var ps = goals.length ? progressAll({ goals: goals, hist: historyGet(ctx), gprog: {} }) : {}
        var top = active[0]
        var s = '档案里有 ' + goals.length + ' 个目标（进行中 ' + active.length + '）、'
          + reviews.length + ' 份周报、' + marks.length + ' 条观察笔记。'
        if (top) {
          var p = ps[top.id]
          s += '首要目标「' + top.title + '」' + (p.insuff ? '暂无足够快照算进度' : '进度 ' + p.pct + '%（' + p.basis + '）') + '。'
        }
        if (reviews.length) s += '最近一份周报（' + reviews[0].weekKey + '）的结论：' + (reviews[0].verdict || '（未填）')
        return s
      } },
      { key: 'ip-source', label: '洞察数字的数据来源', run: function (ctx) {
        return '学习档案的当前值全部现读本机 Store：学习时长取 studyHours，任务取 tasks[].done，'
          + '错题待回顾取 mistakes[].reviewedAt，连续打卡取 studyStreak()，距考试取 settings.examDate。'
          + '只有历史快照（ipHistory）、目标（ipGoals）、周报（ipReviews）、笔记（ipMarks）是插件自己存的（ctx.data）。'
          + '本插件不改写任何站内数据。目标进度=相邻快照的差值，不是凭感觉填的百分比。'
      } },
      { key: 'ip-audit', label: '洞察数据是否可信', run: function (ctx) {
        var d = snap(ctx), issues = []
        var hours = d.raw || {}, todayKey = dkey()
        var future = 0, neg = 0, huge = 0
        Object.keys(hours).forEach(function (k) {
          var v = num(hours[k])
          if (isDay(k) && k > todayKey) future++
          if (v < 0) neg++
          if (v > 24) huge++
        })
        if (future) issues.push('未来日期时长 ' + future + ' 条')
        if (neg) issues.push('负数时长 ' + neg + ' 条')
        if (huge) issues.push('超 24 小时 ' + huge + ' 条')
        if (d.tasks && d.done > d.tasks) issues.push('完成任务数大于总数')
        var goals = goalsGet(ctx)
        if (goals.length && !historyGet(ctx).length) issues.push('有目标但没有快照（进度会显示数据不足）')
        return issues.length ? '数据体检发现问题：' + issues.join('、') + '。建议回原页核对，本插件只读不改。'
          : '数据体检未发现自相矛盾的值；但这只说明形态正常，不代表数据完整。'
      } },
      { key: 'ip-exam', label: '考前剩余与准备度', run: function (ctx) {
        var d = snap(ctx)
        return '距初试 ' + d.left + ' 天；任务完成 ' + d.done + '/' + d.tasks + '（' + d.rate + '%），'
          + '错题待回顾 ' + d.due + ' 道，连续打卡 ' + d.streak + ' 天。'
      } },
    ],
    memory: '用户装有「学习档案」插件（v3）：工具页有总览/目标/周报/笔记/趋势/待办/历史/设置八个视图，'
      + '目标、周报、观察笔记都存在本机（ctx.data），每天自动记一条快照（不上传）。'
      + '用户问「这周学了多久」（focusWeek）、「学习是变好还是变差」（ip-trend）、「接下来做什么」（ip-todo）、'
      + '「打卡多少天」（ip-streak）、「本周目标达成多少」（ip-goal）、「档案里有什么」（ip-file）时可查对应接口；'
      + '目标是用户自己定的，不是系统分配；判断都带证据数字，快照不足就明说不足，不要编造趋势。',

    /* 【保留】原 id 与注册方式 */
    maintabs: [{ id: 'insight-tab', name: '档案', icon: '' + I('target', '档') + '', render: function (ctx, el) { return maintab(ctx, el) } }],
  }

  if (typeof window !== 'undefined' && window.__IP_DEBUG__) {
    window.__ipInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, isDay: isDay,
      shiftDay: shiftDay, dayDiff: dayDiff, weekRange: weekRange, monthRange: monthRange, weekKeyOf: weekKeyOf,
      fmtH: fmtH, fmtMetric: fmtMetric, hashStr: hashStr, uid: uid,
      snap: snap, historyGet: historyGet, historySave: historySave, recordToday: recordToday,
      seriesOf: seriesOf, statsOf: statsOf, insightsOf: insightsOf, todosOf: todosOf,
      normGoal: normGoal, goalsGet: goalsGet, goalsSave: goalsSave, findGoal: findGoal,
      goalProgress: goalProgress, progressAll: progressAll, autoSettle: autoSettle, judgeMeta: judgeMeta,
      normReview: normReview, reviewsGet: reviewsGet, reviewsSave: reviewsSave, findReview: findReview,
      normMark: normMark, marksGet: marksGet, marksSave: marksSave, findMark: findMark, allTags: allTags,
      diffSide: diffSide, toLines: toLines, draftAll: draftAll, saveDraftAll: saveDraftAll,
      undoGet: undoGet, undoSet: undoSet, undoApply: undoApply,
      reportMD: reportMD, archiveJSON: archiveJSON, importArchive: importArchive,
      mount: mount, render: render, stateOf: stateOf, doAct: doAct, VIEWS: VIEWS,
      MAX_HISTORY: MAX_HISTORY, PAGE_DEF: PAGE_DEF
    }
  }

  PluginBus.register(api)
})()
