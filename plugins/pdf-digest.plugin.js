/* pdf-digest.plugin.js — 文献库 · v3.0.0
 *
 * 【为什么从"提炼工具"变成"文献库"】
 * v1 是一次性动作：选 PDF → 抽字 → 提炼 → 看一眼。
 * v2 有了多视图壳和本机文档库，但提炼结果还是**贴在文档上的一个字段**：
 * 同一份讲义换侧重再提炼一次就把上一版覆盖掉；批注只能记一句没有页码的流水；
 * 自测只记"点过哪道题"，没有"这一轮考了多少分"。结果是：用得越久，东西越多，
 * 越找不到、越不敢重提炼、越无法判断自己有没有进步。
 *
 * v3 把四类东西升级成**独立业务实体**，全部存 ctx.data（不进 Store 主集合）：
 *   · docs    文献   —— 一份讲义一个对象：名称/页数/标签/备注/原文状态/归档；
 *   · digests 档案   —— 一份文献可以有多版，**换侧重再提炼是新版本，不覆盖旧的**；
 *                      两版能对比出"新增/消失了哪些考点"；
 *   · notes   批注   —— 带页码与标签（疑问/重点/例子/公式），可搜索、可导出；
 *   · quizLog 自测   —— 一轮一条：答了哪些题、对几道、得分多少；能看正确率走势。
 *
 * 完整闭环：选 PDF（本机解析）→ 入库（判重/标签/备注）→ AI 提炼（多版本）
 * → 版本对比 → 逐页批注 → 出题自测记账 → JSON 回环 / Markdown 报告 → 删除可撤销。
 *
 * 【兼容契约 · 一个字都不改】
 *   · id 'pdf-digest'；VERSION 升到 3.0.0；
 *   · config 的 pages（默认 12，desc 原文）与 kind（考点/公式/例题为主）；
 *   · AI 提炼的 sys / usr 提示词、ctx.ai.has() 判断与报错文案、
 *     ctx.ai.json(sys, usr, { ctx: 'plugin.ai' }) 调用签名；
 *   · window.PdfKit.pick / open / docText 的调用形状，docText 的 onPage(pg, done, total)；
 *   · 送教练走 window.Copilot.open({ send: q })，未就绪走 ctx.Toast.show；
 *   · 导出只走 ctx.api.download(name, text, mime)，绝不写 ctx.download；
 *   · 单次喂 AI / 留存的字数上限 MAX_FEED = 20000；品牌砖 MARK_TILE；
 *   · 能力边界：解析全本地、只读文字层、扫描件如实说读不到、AI 失败不冒充成功；
 *   · 查询 pdf-read / pdf-points / pdf-quiz。
 *
 * 【数据纪律】
 *   全部 key 带 pdf 前缀，单机存储、有上限：文献 24 份、每份 12 版档案、
 *   每份 80 条批注、全局 300 轮自测。v2 的旧数据（文档内嵌 digest、对象形态的
 *   笔记/作答）在 migrate() 里一次性搬成新实体 —— 不丢，但也只搬一次。
 */
;(function () {
  'use strict'

  var VERSION = '3.0.0'
  var PID = 'pdf-digest'
  var NS = 'pd-'
  var SCHEMA = 3

  var K_DOCS = 'pdfDocs'           // 文献
  var K_DIGESTS = 'pdfDigests'     // 提炼档案（多版本）
  var K_NOTES = 'pdfNotes'         // 批注（v3 起是数组；v2 是 {docId:[...]}）
  var K_QUIZLOG = 'pdfQuizLog'     // 自测轮次（v3 起是数组）
  var K_CFG = 'pdfCfg'
  var K_UNDO = 'pdfUndo'           // 最近一次删除（可撤销）
  var K_SCHEMA = 'pdfSchema'
  var K_LAST_VIEW = 'pdfLastView'
  var K_LAST_ID = 'pdfLastDoc'

  /* v2 遗留 key：迁移时读一次，之后不再写 */
  var K_V2_QUIZ = 'pdfQuiz'
  var K_V2_HISTORY = 'pdfHistory'

  var MAX_DOCS = 24                // 本机最多留几份文献
  var MAX_DIGESTS_PER_DOC = 12     // 一份文献最多留几版档案
  var MAX_DIGESTS = 240            // 全局档案上限
  var MAX_NOTES_PER_DOC = 80       // 每份文献批注上限
  var MAX_NOTES = 800              // 全局批注上限
  var MAX_RUNS = 300               // 全局自测轮次上限
  var MAX_PAGE_ROWS = 60           // 逐页表最多显示多少页
  var MAX_FEED = 20000             // 单次喂给 AI / 本机留存的字数上限（原值不变）
  var MAX_NOTE_LEN = 600           // 单条批注长度
  var MAX_DOC_NOTE = 400           // 文献备注长度
  var MAX_TAGS = 6                 // 文献标签个数
  var MAX_TAG_LEN = 16
  var MAX_POINTS = 12
  var MAX_QUIZ = 6
  var KINDS = ['考点为主', '公式为主', '例题为主']
  var NOTE_TAGS = ['疑问', '重点', '例子', '公式']
  var DESC = '本地解析 PDF（不上传）→ 逐页抽文字层 → AI 提炼考点/公式/易错点 + 3 道自测题，可送教练追问、导出 Markdown。'
    + ' 文献库：同一份讲义留多版提炼档案、逐页批注与自测记录，JSON 可回环。'

  /* ---------------- 品牌字形 / 品牌砖（原文保留，let → var） ----------------
   * 页面 + 放大镜（精读提炼）。 MARK_TILE 给导航/工具图标，MARK_INLINE 给页内标题。
   * 渐变 id 带插件前缀 pmMarkG，避免多插件同名 id 抢填充。 */
  var MARK_PATHS = '<path d="M13.5 3.5H5.5a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h6"/>'
    + '<path d="M7.5 7.5h6M7.5 10.5h4"/>'
    + '<circle cx="15.2" cy="13.2" r="4.3"/>'
    + '<path d="M18.4 16.4L21.5 19.5"/>'
  var MARK_TILE = '<svg viewBox="0 0 48 48" width="1em" height="1em" aria-hidden="true">'
    + '<defs><linearGradient id="pmMarkG" x1="0" y1="0" x2="0" y2="1">'
    + '<stop offset="0" stop-color="#0891B2"/><stop offset="1" stop-color="#1D4ED8"/></linearGradient></defs>'
    + '<rect width="48" height="48" rx="13" fill="url(#pmMarkG)"/>'
    + '<g transform="translate(9.6 9.6) scale(1.2)" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'
    + MARK_PATHS + '</g></svg>'
  var MARK_INLINE = '<span style="font-size:18px;line-height:1;display:inline-block;vertical-align:-4px;margin-right:5px">' + MARK_TILE + '</span>'

  /* ══════════════ 1. 基础工具（无依赖） ══════════════ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d) }
  function clamp(v, a, b, d) { var n = num(v, d === undefined ? a : d); return Math.max(a, Math.min(b, n)) }
  function pad2(n) { return String(n < 10 ? '0' + n : n) }
  function now() { return Date.now() }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function trunc(s, n) {
    s = flat(s)
    return s.length > n ? s.slice(0, n - 1) + '…' : s
  }
  function dkey(t) {
    var d = t == null ? new Date() : (t instanceof Date ? t : new Date(t))
    if (isNaN(d.getTime())) d = new Date()
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  function fmtTime(t) {
    var d = new Date(num(t, Date.now()))
    if (isNaN(d.getTime())) return '—'
    return dkey(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }
  function stamp(t) {
    var d = t == null ? new Date() : new Date(t)
    if (isNaN(d.getTime())) d = new Date()
    return dkey(d) + '_' + pad2(d.getHours()) + pad2(d.getMinutes())
  }
  function hashStr(s) {
    var h = 5381
    s = String(s)
    for (var i = 0; i < s.length; i++) h = (((h << 5) + h) ^ s.charCodeAt(i)) | 0
    return h >>> 0
  }
  function docId(name, at) {
    return dkey(at).replace(/-/g, '') + '-' + hashStr(name + '|' + at).toString(36)
  }
  function uid(p) {
    return String(p || 'x') + now().toString(36) + Math.floor(Math.random() * 46656).toString(36)
  }
  /** ES5 记法的浅合并（不依赖 Object.assign，老 WebView 也能跑） */
  function mix(a, b) {
    var o = {}, k
    if (a) for (k in a) { if (Object.prototype.hasOwnProperty.call(a, k)) o[k] = a[k] }
    if (b) for (k in b) { if (Object.prototype.hasOwnProperty.call(b, k)) o[k] = b[k] }
    return o
  }
  /** 图标统一走站内 U.icon，拿不到就退成文字 —— 绝不写原生 emoji */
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
    try { if (ctx && typeof ctx.notify === 'function') ctx.notify({ title: String(msg), level: level || 'info', timeout: 3200 }) }
    catch (e) { }
  }
  function hasKit() { return !!(typeof window !== 'undefined' && window.PdfKit && typeof window.PdfKit.open === 'function') }
  /** 公式走站内渲染器（不是 Markdown）：AI 输出里的 $...$ / 破损 | 伪转义由它兜 */
  function tex(s) {
    try { return Tex.renderInline(String(s == null ? '' : s)) }
    catch (e) { return esc(s) }
  }
  function errText(e) { return String((e && e.message) || e || '未知错误') }
  function keyOf(s) { return flat(s).toLowerCase() }
  function fileNameSafe(s) { return String(s == null ? '' : s).replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim() }

  /* ══════════════ 2. 配置 / 数据访问 ══════════════ */

  function dataGet(ctx, k, d) {
    try {
      if (ctx && typeof ctx.data === 'function') { var v = ctx.data(k); return v == null ? d : v }
    } catch (e) { }
    return d
  }
  function dataSet(ctx, k, v) {
    try { if (ctx && typeof ctx.data === 'function') ctx.data(k, v) } catch (e) { }
    return v
  }
  function keepGet(ctx, k, d) {
    try {
      if (ctx && ctx.keep && typeof ctx.keep.get === 'function') { var v = ctx.keep.get(k); return v == null ? d : v }
    } catch (e) { }
    return d
  }
  function keepSet(ctx, k, v) {
    try { if (ctx && ctx.keep && typeof ctx.keep.set === 'function') ctx.keep.set(k, v) } catch (e) { }
  }
  function aiReady(ctx) {
    try { return !!(ctx && ctx.ai && typeof ctx.ai.has === 'function' && ctx.ai.has()) } catch (e) { return false }
  }

  function cfgGet(ctx) {
    var d = { pages: 12, kind: '考点为主', showPanel: true, autoSave: true, keepText: true }
    try { d.pages = clamp(ctx.config('pages'), 1, 200, 12) } catch (e) { }
    try { var k = String(ctx.config('kind') || ''); if (KINDS.indexOf(k) >= 0) d.kind = k } catch (e) { }
    var got = dataGet(ctx, K_CFG, null)
    if (got && typeof got === 'object') {
      d.showPanel = got.showPanel !== false
      d.autoSave = got.autoSave !== false
      d.keepText = got.keepText !== false
    }
    /* 插件中心的配置优先；ctx.config 在部分环境是只读的，读不到就用本机镜像 */
    try { var a = ctx.config('autoSave'); if (typeof a === 'boolean') d.autoSave = a } catch (e) { }
    try { var t = ctx.config('keepText'); if (typeof t === 'boolean') d.keepText = t } catch (e) { }
    try { var p = ctx.config('showPanel'); if (typeof p === 'boolean') d.showPanel = p } catch (e) { }
    return d
  }
  function cfgLocalSet(ctx, patch) {
    var d = cfgGet(ctx)
    Object.keys(patch || {}).forEach(function (k) { if (k in d) d[k] = patch[k] })
    dataSet(ctx, K_CFG, d)
    return d
  }
  function cfgOfficialSet(ctx, key, val) {
    try { if (ctx && typeof ctx.config === 'function') ctx.config(key, val) } catch (e) { }
  }
  function cfgBoolSet(ctx, key, val) {
    cfgOfficialSet(ctx, key, val)
    var patch = {}
    patch[key] = val
    return cfgLocalSet(ctx, patch)
  }

  /* ══════════════ 3. 实体 · 文献 docs ══════════════
   *
   * 字段：{ id, name, pagesCount, addedAt, updatedAt, tags[], note, textKept, archived }
   * 另带解析产物：chars / text / pagesMeta / emptyPages / clipped。
   *
   * 为什么不把 digest 塞回 doc：一份文献的"当前理解"会变，历史版本必须留着。
   * 删文献 ≠ 删档案：doc 是身份，digest 是判断。身份没了，判断才跟着走。 */

  function normDoc(x) {
    if (!x || typeof x !== 'object') return null
    var name = flat(x.name) || '未命名 PDF'
    var addedAt = num(x.addedAt, num(x.at, now()))
    var text = String(x.text == null ? '' : x.text).slice(0, MAX_FEED)
    var tags = Array.isArray(x.tags) ? x.tags.map(function (t) { return flat(t).slice(0, MAX_TAG_LEN) })
      .filter(Boolean) : []
    /* 去重但保持顺序（同一标签写两遍没有意义） */
    var seen = {}, uniq = []
    tags.forEach(function (t) { var k = t.toLowerCase(); if (!seen[k]) { seen[k] = 1; uniq.push(t) } })
    var pages = Array.isArray(x.pagesMeta) ? x.pagesMeta.slice(0, MAX_PAGE_ROWS).map(function (p) {
      return {
        n: num(p && p.n, 0),
        hasText: !!(p && p.hasText),
        chars: num(p && p.chars),
        prev: flat(p && p.prev).slice(0, 48)
      }
    }) : []
    return {
      id: String(x.id || docId(name, addedAt)),
      name: name,
      pagesCount: clamp(x.pagesCount, 0, 2000, 0),
      addedAt: addedAt,
      updatedAt: num(x.updatedAt, addedAt),
      tags: uniq.slice(0, MAX_TAGS),
      note: String(x.note == null ? '' : x.note).slice(0, MAX_DOC_NOTE),
      textKept: !!text,
      archived: !!x.archived,
      chars: num(x.chars),
      clipped: !!x.clipped,
      text: text,
      emptyPages: (Array.isArray(x.emptyPages) ? x.emptyPages : []).slice(0, 200).map(function (n) { return num(n, 0) }),
      pagesMeta: pages
    }
  }

  function sortDocs(list) {
    return list.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt })
  }
  function docsGet(ctx) {
    var raw = dataGet(ctx, K_DOCS, null)
    if (!Array.isArray(raw)) return []
    var out = []
    for (var i = 0; i < raw.length; i++) {
      var d = normDoc(raw[i])
      if (d && out.length < MAX_DOCS) out.push(d)
    }
    return sortDocs(out)
  }
  function docsSave(ctx, list) {
    var out = (list || []).map(normDoc).filter(Boolean)
    out = sortDocs(out).slice(0, MAX_DOCS)
    dataSet(ctx, K_DOCS, out)
    return out
  }
  function findDoc(list, id) {
    for (var i = 0; i < (list || []).length; i++) if (list[i] && list[i].id === id) return list[i]
    return null
  }
  function upsertDoc(list, doc) {
    var out = [], hit = false
    for (var i = 0; i < (list || []).length; i++) {
      if (list[i].id === doc.id) { out.push(doc); hit = true } else out.push(list[i])
    }
    if (!hit) out.unshift(doc)
    return out
  }
  function docAdd(ctx, doc) {
    return docsSave(ctx, upsertDoc(docsGet(ctx), doc))
  }
  function docPatch(ctx, id, patch) {
    var list = docsGet(ctx)
    var d = findDoc(list, id)
    if (!d) return list
    return docsSave(ctx, upsertDoc(list, normDoc(mix(d, mix(patch, { updatedAt: now() })))))
  }
  function docDel(ctx, id) {
    return docsSave(ctx, docsGet(ctx).filter(function (d) { return d.id !== id }))
  }
  /** 判重口径：name（去空白、不分大小写）+ pagesCount。不按文件字节比 —— 插件拿不到稳定指纹。 */
  function dupDocs(list, name, pagesCount) {
    var k = keyOf(name), n = num(pagesCount)
    var hit = null
    ;(list || []).forEach(function (d) {
      if (hit) return
      if (keyOf(d.name) === k && num(d.pagesCount) === n) hit = d
    })
    return hit
  }
  /** 原文状态：要能区分"扫描件本来没有"和"我们按设置没留" —— 两者下一步完全不同 */
  function textState(d) {
    if (!d) return '—'
    if (d.text) return '已保留 ' + d.text.length + ' 字（可重新提炼）'
    if (d.pagesCount && d.emptyPages && d.emptyPages.length >= d.pagesCount) return '文字层为空（扫描件 / 图片版）'
    return '原文未留存（设置里关掉了留存）'
  }

  /* ══════════════ 4. 实体 · 提炼档案 digests ══════════════
   *
   * 字段：{ id, docId, kind, at, points[], formulas[], traps[], quiz[], version }
   * version 在**同一份文献内**递增，与时间一起决定"第几版"。 */

  function strArr(x, max) {
    if (!Array.isArray(x)) return []
    return x.filter(function (y) { return y != null && String(y) !== '' })
      .map(function (y) { return String(y).slice(0, 600) })
      .slice(0, max)
  }
  function normDigest(x) {
    if (!x || typeof x !== 'object') return null
    var quiz = (Array.isArray(x.quiz) ? x.quiz : []).slice(0, MAX_QUIZ).map(function (q) {
      return { q: String((q && q.q) || '').slice(0, 800), a: String((q && q.a) || '').slice(0, 1600) }
    }).filter(function (q) { return q.q || q.a })
    var kind = String(x.kind || x.kindName || '考点为主')
    if (KINDS.indexOf(kind) < 0) kind = '考点为主'
    return {
      id: String(x.id || uid('dg')),
      docId: String(x.docId || ''),
      kind: kind,
      at: num(x.at, now()),
      points: strArr(x.points, MAX_POINTS),
      formulas: strArr(x.formulas, MAX_POINTS),
      traps: strArr(x.traps, MAX_POINTS),
      quiz: quiz,
      version: Math.max(1, Math.floor(num(x.version, 1))),
      chars: num(x.chars)
    }
  }

  function digestsGet(ctx) {
    var raw = dataGet(ctx, K_DIGESTS, null)
    if (!Array.isArray(raw)) return []
    var out = []
    for (var i = 0; i < raw.length; i++) {
      var d = normDigest(raw[i])
      if (d) out.push(d)
    }
    return out.sort(function (a, b) { return b.at - a.at })
  }
  /** 保存时按「每份文献保留最新 N 版」+「全局上限」收敛，避免无限膨胀 */
  function digestsSave(ctx, list) {
    var arr = (list || []).map(normDigest).filter(Boolean)
    arr.sort(function (a, b) { return b.at - a.at })
    var per = {}, keep = []
    for (var i = 0; i < arr.length; i++) {
      var d = arr[i]
      var n = per[d.docId] || 0
      if (n >= MAX_DIGESTS_PER_DOC) continue
      per[d.docId] = n + 1
      keep.push(d)
    }
    keep = keep.slice(0, MAX_DIGESTS)
    dataSet(ctx, K_DIGESTS, keep)
    return keep
  }
  function findDigest(list, id) {
    for (var i = 0; i < (list || []).length; i++) if (list[i] && list[i].id === id) return list[i]
    return null
  }
  function digestsOf(list, docId) {
    return (list || []).filter(function (d) { return d.docId === docId })
      .sort(function (a, b) { return b.version - a.version })
  }
  function latestDigest(list, docId) {
    var arr = digestsOf(list, docId)
    return arr.length ? arr[0] : null
  }
  function nextVersion(list, docId) {
    var arr = digestsOf(list, docId), v = 0
    arr.forEach(function (d) { if (d.version > v) v = d.version })
    return v + 1
  }
  function hasQuiz(d) { return !!(d && d.quiz && d.quiz.length) }

  function addDigest(ctx, docId, parsed, kind, chars) {
    var list = digestsGet(ctx)
    var dg = normDigest({
      id: uid('dg'), docId: docId, kind: kind, at: now(), version: nextVersion(list, docId),
      points: parsed.points, formulas: parsed.formulas, traps: parsed.traps, quiz: parsed.quiz,
      chars: chars
    })
    list.push(dg)
    list = digestsSave(ctx, list)
    docPatch(ctx, docId, {})
    return { digest: dg, list: list }
  }
  function delDigest(ctx, id) {
    return digestsSave(ctx, digestsGet(ctx).filter(function (d) { return d.id !== id }))
  }

  /* ══════════════ 5. 实体 · 批注 notes ══════════════
   *
   * 字段：{ id, docId, page, text, tag: '疑问'|'重点'|'例子'|'公式', createdAt }
   * 页码是硬要求：没有页码的批注，复习时找不到原文，等于没记。 */

  function normTag(t) {
    var s = flat(t)
    return NOTE_TAGS.indexOf(s) >= 0 ? s : '重点'
  }
  function normNote(x) {
    if (!x || typeof x !== 'object') return null
    var text = String(x.text == null ? '' : x.text).slice(0, MAX_NOTE_LEN)
    if (!flat(text)) return null
    return {
      id: String(x.id || uid('nt')),
      docId: String(x.docId || ''),
      page: clamp(x.page, 0, 2000, 0),
      text: text,
      tag: normTag(x.tag),
      createdAt: num(x.createdAt, now())
    }
  }
  function notesGet(ctx) {
    var raw = dataGet(ctx, K_NOTES, null)
    if (!Array.isArray(raw)) return []
    var out = []
    for (var i = 0; i < raw.length && out.length < MAX_NOTES; i++) {
      var n = normNote(raw[i])
      if (n) out.push(n)
    }
    return out.sort(function (a, b) { return b.createdAt - a.createdAt })
  }
  function notesSave(ctx, list) {
    var arr = (list || []).map(normNote).filter(Boolean)
    arr.sort(function (a, b) { return b.createdAt - a.createdAt })
    var per = {}, keep = []
    for (var i = 0; i < arr.length; i++) {
      var n = arr[i]
      var c = per[n.docId] || 0
      if (c >= MAX_NOTES_PER_DOC) continue
      per[n.docId] = c + 1
      keep.push(n)
    }
    keep = keep.slice(0, MAX_NOTES)
    dataSet(ctx, K_NOTES, keep)
    return keep
  }
  function notesOf(list, docId) {
    return (list || []).filter(function (n) { return n.docId === docId })
      .sort(function (a, b) { return (a.page - b.page) || (b.createdAt - a.createdAt) })
  }
  function noteAdd(ctx, docId, page, text, tag) {
    var body = String(text == null ? '' : text).slice(0, MAX_NOTE_LEN)
    if (!flat(body)) return notesGet(ctx)
    var list = notesGet(ctx)
    list.unshift(normNote({ id: uid('nt'), docId: docId, page: page, text: body, tag: tag, createdAt: now() }))
    return notesSave(ctx, list)
  }
  function noteDel(ctx, id) {
    return notesSave(ctx, notesGet(ctx).filter(function (n) { return n.id !== id }))
  }

  /* ══════════════ 6. 实体 · 自测记录 quizLog ══════════════
   *
   * 字段：{ id, docId, digestId, at, answers: [{ qi, correct }], score }
   * score = 本轮答对 / 本轮作答（0-100）。未作答的题不进分母 —— 不把"没做"算成"做错"。 */

  function normRun(x) {
    if (!x || typeof x !== 'object') return null
    var answers = (Array.isArray(x.answers) ? x.answers : []).map(function (a) {
      return { qi: clamp(a && a.qi, 0, 99, 0), correct: !!(a && a.correct) }
    }).filter(function (a) { return a.qi >= 0 })
    if (!answers.length) return null
    var right = 0
    answers.forEach(function (a) { if (a.correct) right++ })
    var score = isFinite(Number(x.score)) && x.score !== null ? clamp(x.score, 0, 100, 0) : Math.round(right / answers.length * 100)
    return {
      id: String(x.id || uid('qn')),
      docId: String(x.docId || ''),
      digestId: String(x.digestId || ''),
      at: num(x.at, now()),
      answers: answers,
      score: score
    }
  }
  function quizLogGet(ctx) {
    var raw = dataGet(ctx, K_QUIZLOG, null)
    if (!Array.isArray(raw)) return []
    var out = []
    for (var i = 0; i < raw.length; i++) {
      var r = normRun(raw[i])
      if (r) out.push(r)
    }
    return out.sort(function (a, b) { return b.at - a.at }).slice(0, MAX_RUNS)
  }
  function quizLogSave(ctx, list) {
    var out = (list || []).map(normRun).filter(Boolean)
      .sort(function (a, b) { return b.at - a.at }).slice(0, MAX_RUNS)
    dataSet(ctx, K_QUIZLOG, out)
    return out
  }
  function runsOf(list, docId) {
    return (list || []).filter(function (r) { return r.docId === docId })
      .sort(function (a, b) { return b.at - a.at })
  }
  function runAdd(ctx, rec) {
    var one = normRun(rec)
    if (!one) return null
    var list = quizLogGet(ctx)
    list.unshift(one)
    quizLogSave(ctx, list)
    return one
  }
  function runDel(ctx, id) {
    return quizLogSave(ctx, quizLogGet(ctx).filter(function (r) { return r.id !== id }))
  }
  function runsReset(ctx, docId) {
    return quizLogSave(ctx, quizLogGet(ctx).filter(function (r) { return r.docId !== docId }))
  }
  function runRight(r) {
    var n = 0
    ;(r && r.answers ? r.answers : []).forEach(function (a) { if (a.correct) n++ })
    return n
  }

  /* ══════════════ 7. 撤销 ══════════════
   * 单槽撤销，装得下四类实体。删除文献时连同它的档案/批注/作答一起进撤销槽，
   * 撤销就是把四类都按 id 并回去 —— 这样"删错了"不会变成"档案还在但文献没了"。 */

  function undoGet(ctx) {
    var u = dataGet(ctx, K_UNDO, null)
    if (!u || typeof u !== 'object') return null
    var docs = (Array.isArray(u.docs) ? u.docs : []).map(normDoc).filter(Boolean)
    var dgs = (Array.isArray(u.digests) ? u.digests : []).map(normDigest).filter(Boolean)
    var nts = (Array.isArray(u.notes) ? u.notes : []).map(normNote).filter(Boolean)
    var rns = (Array.isArray(u.quizLog) ? u.quizLog : []).map(normRun).filter(Boolean)
    if (!docs.length && !dgs.length && !nts.length && !rns.length) return null
    return { at: num(u.at), label: flat(u.label) || '删除', docs: docs, digests: dgs, notes: nts, quizLog: rns }
  }
  function undoSet(ctx, payload, label) {
    var p = payload || {}
    var n = (p.docs || []).length + (p.digests || []).length + (p.notes || []).length + (p.quizLog || []).length
    if (!n) return null
    return dataSet(ctx, K_UNDO, {
      at: now(), label: label || '删除',
      docs: p.docs || [], digests: p.digests || [], notes: p.notes || [], quizLog: p.quizLog || []
    })
  }
  function undoClear(ctx) { dataSet(ctx, K_UNDO, null) }
  function undoApply(ctx, u) {
    var docs = docsGet(ctx)
    ;(u.docs || []).forEach(function (d) { docs = upsertDoc(docs, d) })
    docsSave(ctx, docs)
    var dgs = digestsGet(ctx)
    ;(u.digests || []).forEach(function (d) { dgs = upsertById(dgs, d) })
    digestsSave(ctx, dgs)
    var nts = notesGet(ctx)
    ;(u.notes || []).forEach(function (n) { nts = upsertById(nts, n) })
    notesSave(ctx, nts)
    var rns = quizLogGet(ctx)
    ;(u.quizLog || []).forEach(function (r) { rns = upsertById(rns, r) })
    quizLogSave(ctx, rns)
    undoClear(ctx)
  }
  function upsertById(list, item) {
    var out = [], hit = false
    for (var i = 0; i < (list || []).length; i++) {
      if (list[i].id === item.id) { out.push(item); hit = true } else out.push(list[i])
    }
    if (!hit) out.unshift(item)
    return out
  }

  /* ══════════════ 8. 迁移 v2 → v3 ══════════════
   *
   * v2 的形状：doc.digest（单版）、pdfNotes 是 {docId:[{id,text,at,kind}]}、
   * pdfQuiz 是 {docId:[{i,ok,at}]}、pdfHistory 是提炼流水。
   * 这里把能确定归属的都搬成实体，搬不动的（历史流水）直接丢 —— 档案本身已经保留了
   * 每次提炼的时间与条数，流水是冗余的。 */

  function migrate(ctx) {
    var v = num(dataGet(ctx, K_SCHEMA, 0))
    if (v >= SCHEMA) return

    var rawDocs = dataGet(ctx, K_DOCS, null)
    var docs = [], dgs = []

    if (Array.isArray(rawDocs)) {
      rawDocs.forEach(function (r) {
        var d = normDoc(r)
        if (!d) return
        docs.push(d)
        if (r && r.digest && typeof r.digest === 'object') {
          var g = r.digest
          var hasAny = (Array.isArray(g.points) && g.points.length)
            || (Array.isArray(g.formulas) && g.formulas.length)
            || (Array.isArray(g.traps) && g.traps.length)
            || (Array.isArray(g.quiz) && g.quiz.length)
          if (hasAny) {
            dgs.push(normDigest({
              id: uid('dg'), docId: d.id, kind: String(g.kindName || '考点为主') || '考点为主',
              at: d.updatedAt || d.addedAt, points: g.points, formulas: g.formulas,
              traps: g.traps, quiz: g.quiz, version: 1, chars: d.chars
            }))
          }
        }
      })
      docsSave(ctx, docs)
      digestsSave(ctx, dgs)
    }

    /* 旧笔记：对象（按 docId 分组）→ 数组。kind==='ask' 是当时的"追问"，迁成"疑问"。 */
    var rawNotes = dataGet(ctx, K_NOTES, null)
    if (rawNotes && !Array.isArray(rawNotes) && typeof rawNotes === 'object') {
      var outNotes = []
      Object.keys(rawNotes).forEach(function (docId2) {
        var arr = rawNotes[docId2]
        if (!Array.isArray(arr)) return
        arr.forEach(function (n) {
          var one = normNote({
            id: n && n.id ? String(n.id) : uid('nt'),
            docId: docId2,
            page: 0,
            text: n && n.text,
            tag: n && n.kind === 'ask' ? '疑问' : '重点',
            createdAt: n && n.at
          })
          if (one) outNotes.push(one)
        })
      })
      notesSave(ctx, outNotes)
    } else if (Array.isArray(rawNotes)) {
      notesSave(ctx, notesGet(ctx))
    }

    /* 旧作答：对象（docId → 单题点击流水）→ 一轮一条（按文献归并）。
     * 这是重建，不是原始记录：把同一份文献的历史点击合成"一轮"，时间取最后一次。 */
    var rawQuiz = dataGet(ctx, K_V2_QUIZ, null)
    if (rawQuiz && !Array.isArray(rawQuiz) && typeof rawQuiz === 'object') {
      var outRuns = []
      Object.keys(rawQuiz).forEach(function (docId2) {
        var arr = rawQuiz[docId2]
        if (!Array.isArray(arr) || !arr.length) return
        var answers = [], latest = 0
        arr.forEach(function (a) {
          if (!a || typeof a !== 'object') return
          answers.push({ qi: num(a.i), correct: !!a.ok })
          var at = num(a.at)
          if (at > latest) latest = at
        })
        if (!answers.length) return
        var dg = latestDigest(dgs, docId2)
        outRuns.push(normRun({
          id: uid('qn'), docId: docId2, digestId: dg ? dg.id : '',
          at: latest || now(), answers: answers
        }))
      })
      quizLogSave(ctx, outRuns)
    }

    /* 旧流水不再需要：档案里的 at / 条数已经覆盖它 */
    if (Array.isArray(dataGet(ctx, K_V2_HISTORY, null))) dataSet(ctx, K_V2_HISTORY, null)
    dataSet(ctx, K_SCHEMA, SCHEMA)
  }

  /* ══════════════ 9. 统计与版本差异 ══════════════ */

  function statsOf(docs, digests, notes, quizLog) {
    var st = {
      docs: 0, archived: 0, digested: 0, versions: (digests || []).length,
      notes: (notes || []).length, runs: (quizLog || []).length,
      points: 0, formulas: 0, traps: 0, questions: 0, pages: 0, chars: 0,
      tries: 0, rights: 0, accuracy: null
    }
    ;(docs || []).forEach(function (d) {
      if (d.archived) st.archived++
      else st.docs++
      st.pages += d.pagesCount
      st.chars += d.chars
      var dgs = digestsOf(digests, d.id)
      if (dgs.length) st.digested++
      var latest = dgs.length ? dgs[0] : null
      if (latest) {
        st.points += latest.points.length
        st.formulas += latest.formulas.length
        st.traps += latest.traps.length
        st.questions += latest.quiz.length
      }
    })
    ;(quizLog || []).forEach(function (r) {
      st.tries += r.answers.length
      st.rights += runRight(r)
    })
    st.accuracy = st.tries ? Math.round(st.rights / st.tries * 100) : null
    return st
  }
  function docStatsOf(S, d) {
    var dgs = digestsOf(S.digests, d.id)
    var runs = runsOf(S.quizLog, d.id)
    var notes = notesOf(S.notes, d.id)
    var best = 0, sum = 0, tries = 0, rights = 0
    runs.forEach(function (r) {
      if (r.score > best) best = r.score
      sum += r.score
      tries += r.answers.length
      rights += runRight(r)
    })
    return {
      versions: dgs.length,
      latestVersion: dgs.length ? dgs[0].version : 0,
      notes: notes.length,
      runs: runs.length,
      best: runs.length ? best : 0,
      avg: runs.length ? Math.round(sum / runs.length) : 0,
      tries: tries,
      rights: rights,
      acc: tries ? Math.round(rights / tries * 100) : null
    }
  }
  function diffList(a, b) {
    var ka = {}, kb = {}, added = [], removed = [], kept = []
    ;(a || []).forEach(function (x) { ka[keyOf(x)] = x })
    ;(b || []).forEach(function (x) { kb[keyOf(x)] = x })
    ;(b || []).forEach(function (x) { if (!ka[keyOf(x)]) added.push(x) })
    ;(a || []).forEach(function (x) {
      if (!kb[keyOf(x)]) removed.push(x)
      else kept.push(x)
    })
    return { added: added, removed: removed, kept: kept }
  }
  function diffDigests(a, b) {
    return {
      points: diffList(a && a.points, b && b.points),
      formulas: diffList(a && a.formulas, b && b.formulas),
      traps: diffList(a && a.traps, b && b.traps),
      quiz: { from: (a && a.quiz ? a.quiz.length : 0), to: (b && b.quiz ? b.quiz.length : 0) }
    }
  }

  /* ══════════════ 10. 样式（完整设计层，含夜间与窄屏） ══════════════ */

  var CSS = [
    '.' + NS + 'page{display:flex;flex-direction:column;gap:12px;max-width:1180px;margin:0 auto}',
    '.' + NS + 'hero{border-radius:14px;padding:17px 19px;background:var(--glass-bg);border:1px solid var(--line);position:relative;overflow:hidden}',
    '.' + NS + 'hero:after{content:"";position:absolute;right:-40px;top:-60px;width:180px;height:180px;border-radius:50%;background:radial-gradient(circle,var(--accent-text),transparent 70%);opacity:.1;pointer-events:none}',
    '.' + NS + 'hero h3{margin:0 0 6px;font-size:16px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.' + NS + 'hero p{margin:0;color:var(--text-secondary);font-size:12.5px;line-height:1.8}',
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
    '.' + NS + 'grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}',
    '.' + NS + 'bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}',
    '.' + NS + 'row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;padding:7px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'row:last-child{border-bottom:0}',
    '.' + NS + 'row span{color:var(--text-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.' + NS + 'row b{white-space:nowrap;font-weight:600}',
    '.' + NS + 'note{display:flex;gap:9px;padding:9px 11px;border-radius:10px;margin-bottom:8px;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.75}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue)}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.9;padding:14px 4px;text-align:center}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s;font-family:inherit}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.mini{padding:3px 8px;font-size:11px}',
    '.' + NS + 'btn.danger{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'btn:disabled{opacity:.45;cursor:not-allowed}',
    '.' + NS + 'lnk{border:0;background:transparent;color:var(--text-primary);font-size:13px;font-weight:600;cursor:pointer;padding:0;text-align:left;font-family:inherit}',
    '.' + NS + 'lnk:hover{color:var(--accent-text);text-decoration:underline}',
    '.' + NS + 'inp{border:1px solid var(--line);border-radius:8px;padding:6px 9px;background:var(--bg-muted,transparent);color:var(--text-primary);font-size:12px;font-family:inherit;box-sizing:border-box}',
    '.' + NS + 'inp:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'inp.w100{width:100%}',
    '.' + NS + 'ta{width:100%;min-height:78px;resize:vertical;line-height:1.75}',
    '.' + NS + 'lbl{font-size:11px;color:var(--text-secondary);margin:8px 0 3px}',
    '.' + NS + 'hint{font-size:11px;color:var(--text-secondary);line-height:1.75}',
    '.' + NS + 'list{display:flex;flex-direction:column;gap:7px}',
    '.' + NS + 'item{border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--glass-bg);display:flex;gap:10px;align-items:flex-start}',
    '.' + NS + 'item.on{border-color:var(--accent-text);box-shadow:0 0 0 1px var(--accent-text) inset}',
    '.' + NS + 'item-main{flex:1;min-width:0}',
    '.' + NS + 'item-name{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    '.' + NS + 'item-meta{font-size:11px;color:var(--text-secondary);margin-top:3px;line-height:1.7}',
    '.' + NS + 'item-note{font-size:12px;line-height:1.7;margin-top:4px;color:var(--text-primary);word-break:break-word}',
    '.' + NS + 'item-acts{display:flex;flex-direction:column;gap:4px}',
    '.' + NS + 'chips{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}',
    '.' + NS + 'chip{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:10px;color:var(--text-secondary);white-space:nowrap}',
    '.' + NS + 'chip.acc{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'chip.ok{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
    '.' + NS + 'chip.warn{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'chip.q{border-color:#1D4ED8;color:#1D4ED8}',
    '.' + NS + 'chip.k{border-color:#B45309;color:#B45309}',
    '.' + NS + 'chip.e{border-color:#0E7490;color:#0E7490}',
    '.' + NS + 'chip.f{border-color:#7C3AED;color:#7C3AED}',
    '.' + NS + 'sec{margin-top:10px}',
    '.' + NS + 'sec b{font-size:12.5px}',
    '.' + NS + 'sec ul{margin:5px 0 0;padding-left:18px;font-size:12.5px;line-height:1.85}',
    '.' + NS + 'sec li{margin-bottom:3px}',
    '.' + NS + 'q{padding:9px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'q:last-child{border-bottom:0}',
    '.' + NS + 'q-t{font-size:13px;line-height:1.75}',
    '.' + NS + 'q-a{margin-top:5px;font-size:12px;opacity:.9;line-height:1.75}',
    '.' + NS + 'q-a summary{cursor:pointer;color:var(--accent-text);font-size:11.5px}',
    '.' + NS + 'prog{height:8px;border-radius:99px;background:var(--line);overflow:hidden;margin:6px 0 2px}',
    '.' + NS + 'prog i{display:block;height:100%;border-radius:99px;background:var(--accent-text)}',
    '.' + NS + 'vers{display:flex;flex-direction:column;gap:5px}',
    '.' + NS + 'ver{display:flex;align-items:center;gap:9px;padding:6px 8px;border:1px solid transparent;border-radius:8px;font-size:12px}',
    '.' + NS + 'ver:hover{background:var(--bg-muted,rgba(0,0,0,.02))}',
    '.' + NS + 'ver.on{border-color:var(--accent-text);background:var(--bg-muted,rgba(0,0,0,.02))}',
    '.' + NS + 'ver .' + NS + 'lnk{min-width:34px}',
    '.' + NS + 'ver-meta{flex:1;min-width:0;color:var(--text-secondary);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.' + NS + 'diff{border-top:1px dashed var(--line);padding:8px 0;font-size:12px;line-height:1.8}',
    '.' + NS + 'diff:first-of-type{border-top:0}',
    '.' + NS + 'diff-hd{display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '.' + NS + 'diff-hd span{display:flex;gap:4px;flex-wrap:wrap}',
    '.' + NS + 'diff-add{color:var(--ok,#2e9e5b);margin-top:4px;font-size:11.5px}',
    '.' + NS + 'diff-del{color:var(--danger,#d9534f);margin-top:2px;font-size:11.5px;text-decoration:line-through;opacity:.85}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'table tr:last-child td{border-bottom:0}',
    '.' + NS + 'bars{display:flex;align-items:flex-end;gap:3px;height:34px;margin-top:8px}',
    '.' + NS + 'bars i{flex:1;background:var(--accent-text);opacity:.65;border-radius:2px 2px 0 0;min-height:2px}',
    '.' + NS + 'field{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px}',
    '.' + NS + 'field:last-child{border-bottom:0}',
    '.' + NS + 'field label{color:var(--text-secondary)}',
    '.' + NS + 'page-row{display:flex;gap:8px;align-items:baseline;padding:4px 0;border-bottom:1px solid var(--line)}',
    '.' + NS + 'page-row:last-child{border-bottom:0}',
    '.' + NS + 'pg-n{flex:0 0 62px;font-size:12px;opacity:.75}',
    '.' + NS + 'pg-c{flex:0 0 68px;font-size:12px}',
    '.' + NS + 'pg-p{flex:1;min-width:0;font-size:12px;opacity:.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.' + NS + 'panel{padding:10px 12px;font-size:12px;line-height:1.7}',
    '.' + NS + 'panel-hd{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:7px}',
    '.' + NS + 'ic{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}.' + NS + 'grid2{grid-template-columns:1fr}}',
    'html[data-theme="night"] .' + NS + 'note.good{border-left-color:#6ddc9a}',
    'html[data-theme="night"] .' + NS + 'diff-add{color:#6ddc9a}'
  ].join('\n')

  function style(ctx) {
    try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { }
  }

  /* ══════════════ 11. 片段：标题 / KPI / 标签 / 列表块 ══════════════ */

  function hero(titleHtml, bodyHtml) {
    return '<section class="' + NS + 'hero"><h3>' + titleHtml + '</h3><p>' + bodyHtml + '</p></section>'
  }
  function kpiStrip(cells) {
    return '<div class="' + NS + 'kpis">' + cells.map(function (c) {
      return '<div class="' + NS + 'kpi"><b>' + esc(c[1]) + '</b><span>' + esc(c[0])
        + (c[2] ? '<i>' + esc(c[2]) + '</i>' : '') + '</span></div>'
    }).join('') + '</div>'
  }
  function notice(level, html) {
    return '<div class="' + NS + 'note ' + level + '"><div>' + html + '</div></div>'
  }
  function chip(text, cls) {
    return '<span class="' + NS + 'chip' + (cls ? ' ' + cls : '') + '">' + esc(text) + '</span>'
  }
  function tagCls(tag) {
    if (tag === '疑问') return 'q'
    if (tag === '例子') return 'e'
    if (tag === '公式') return 'f'
    return 'k'
  }
  function btn(act, v, label, cls, disabled, title) {
    return '<button class="' + NS + 'btn' + (cls ? ' ' + cls : '') + '"'
      + ' data-act="' + esc(act) + '"'
      + (v === null || v === undefined ? '' : ' data-v="' + esc(v) + '"')
      + (title ? ' title="' + esc(title) + '"' : '')
      + (disabled ? ' disabled' : '') + '>' + label + '</button>'
  }
  function row(label, html) {
    return '<div class="' + NS + 'row"><span>' + esc(label) + '</span><b>' + html + '</b></div>'
  }
  function statStrip(st) {
    return kpiStrip([
      ['文献', String(st.docs), st.archived ? '归档 ' + st.archived : '在用'],
      ['已提炼', String(st.digested), '份文献'],
      ['档案版本', String(st.versions), '多版保留'],
      ['批注', String(st.notes), '条'],
      ['自测', st.accuracy === null ? '—' : st.accuracy + '%', st.tries ? st.tries + ' 次作答' : '尚未作答']
    ])
  }
  function blockList(title, arr, useTex) {
    if (!arr || !arr.length) return ''
    var h = ''
    for (var i = 0; i < arr.length; i++) h += '<li>' + (useTex ? tex(arr[i]) : esc(arr[i])) + '</li>'
    return '<div class="' + NS + 'sec"><b>' + esc(title) + '（' + arr.length + '）</b><ul>' + h + '</ul></div>'
  }
  function pageTable(doc) {
    if (!doc || !doc.pagesMeta || !doc.pagesMeta.length) return ''
    var rows = ''
    for (var i = 0; i < doc.pagesMeta.length; i++) {
      var p = doc.pagesMeta[i]
      rows += '<div class="' + NS + 'page-row">'
        + '<span class="' + NS + 'pg-n">第 ' + p.n + ' 页</span>'
        + '<span class="' + NS + 'pg-c">' + (p.hasText ? p.chars + ' 字' : '无文字层') + '</span>'
        + '<span class="' + NS + 'pg-p">' + (p.prev ? esc(p.prev) : '—') + '</span></div>'
    }
    var more = doc.pagesCount > doc.pagesMeta.length
      ? '<p class="' + NS + 'hint">仅列前 ' + doc.pagesMeta.length + ' 页，本次共读 ' + doc.pagesCount + ' 页。</p>' : ''
    return '<details style="margin-top:12px"><summary class="' + NS + 'hint">逐页文字层（' + doc.pagesMeta.length + ' 页）</summary>' + rows + more + '</details>'
  }
  function textOf(S, doc) {
    if (!doc) return ''
    if (doc.text) return doc.text
    return (S && S.sessionText && S.sessionText[doc.id]) ? S.sessionText[doc.id] : ''
  }

  /* ══════════════ 12. 视图 · 文献库 ══════════════ */

  function docList(S) {
    var q = keyOf(S.q)
    var list = S.docs.filter(function (d) {
      if (S.filter === 'archived') {
        if (!d.archived) return false
      } else {
        if (d.archived) return false
        var dgs = digestsOf(S.digests, d.id)
        if (S.filter === 'digested' && !dgs.length) return false
        if (S.filter === 'plain' && dgs.length) return false
        if (S.filter === 'notext' && d.text) return false
      }
      if (!q) return true
      return keyOf(d.name + ' ' + d.tags.join(' ') + ' ' + d.note).indexOf(q) >= 0
    })
    if (S.sort === 'added') list.sort(function (a, b) { return b.addedAt - a.addedAt })
    else if (S.sort === 'name') list.sort(function (a, b) { return a.name.localeCompare(b.name) })
    else if (S.sort === 'pages') list.sort(function (a, b) { return b.pagesCount - a.pagesCount })
    else list.sort(function (a, b) { return b.updatedAt - a.updatedAt })
    return list
  }

  function dupCard(S) {
    var d = S.dup
    if (!d) return ''
    var ex = findDoc(S.docs, d.existingId)
    return '<section class="' + NS + 'card"><h4>' + I('warn', '!') + ' 库里已有同名同页数的文献</h4>'
      + notice('warn', '《' + esc(d.doc.name) + '》' + d.doc.pagesCount + ' 页，和已有的《' + esc(ex ? ex.name : d.doc.name) + '》'
        + (ex ? '（' + esc(fmtTime(ex.updatedAt)) + ' 更新，' + digestsOf(S.digests, ex.id).length + ' 版档案）' : '')
        + '看着是同一份文件。<b>请确认怎么处理</b>')
      + '<div class="' + NS + 'acts">'
      + btn('dup-update', d.existingId, '更新那份的文字层（保留档案与批注）', 'pri')
      + btn('dup-new', null, '另存为新文献')
      + btn('dup-cancel', null, '丢弃这次解析')
      + '</div>'
      + '<p class="' + NS + 'hint" style="margin:8px 0 0">判重口径是「文件名 + 页数」，不读文件内容。'
      + '同一份讲义只是重新解析一次，选第一项最稳；两个不同版本的同名讲义，选第二项。</p>'
      + '</section>'
  }
  function parsedCard(S) {
    var d = S.parsed
    if (!d) return ''
    return '<section class="' + NS + 'card"><h4>' + I('fileText', '文') + ' 这份 PDF 已解析好，按设置没有自动入库</h4>'
      + notice('info', '《' + esc(d.doc.name) + '》' + d.doc.pagesCount + ' 页 · ' + d.doc.chars + ' 字。'
        + '「解析后自动存入文献库」现在是关的，所以先放在这儿等你决定。')
      + '<div class="' + NS + 'acts">'
      + btn('parse-save', null, '存入文献库', 'pri')
      + btn('parse-drop', null, '丢弃这次解析')
      + '</div></section>'
  }

  function libHead(ctx, S) {
    var cur = S.cur
    var canDigest = !!(cur && textOf(S, cur))
    var out = []
    out.push(hero(MARK_INLINE + ' 文献库',
      'PDF 在本机解析（pdf.js + 独立 worker），文件不上传、不联网，只读文字层。'
      + '一份文献可以有多版提炼档案、逐页批注和自测记录；删除与归档都能撤销。'
      + '提炼侧重 <b>' + esc(S.cfg.kind) + '</b>，单次最多读 <b>' + S.cfg.pages + '</b> 页，'
      + '库容 ' + S.stats.docs + '/' + MAX_DOCS + ' 份。'))
    out.push('<div class="' + NS + 'acts" style="margin-top:0">'
      + btn('pick', null, I('fileText', '选') + ' 选择 PDF', 'pri')
      + btn('digest', null, I('cpBrain', '炼') + ' AI 提炼', '', !canDigest,
        canDigest ? '用它当前的文字层再提炼一版（旧版会留着）' : '先选一份有文字层的文献')
      + btn('export-lib', null, I('cpDownload', '导') + ' 导出报告', '', !S.docs.length)
      + btn('ask', null, '送教练追问', '', !latestDigest(S.digests, cur ? cur.id : ''))
      + '</div>')
    if (S.err) out.push(notice('warn', esc(S.err)))
    if (S.busy) out.push(notice('info', esc(S.note || '处理中…')))
    if (S.dup) out.push(dupCard(S))
    if (S.parsed) out.push(parsedCard(S))
    out.push(statStrip(S.stats))
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="lib-q" placeholder="搜文件名 / 标签 / 备注" value="' + esc(S.q) + '" style="flex:1;min-width:180px">'
      + '<select class="' + NS + 'inp" data-act="lib-filter">'
      + [['all', '全部文献'], ['digested', '已提炼'], ['plain', '未提炼'], ['notext', '无原文留存'], ['archived', '已归档']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.filter === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '<select class="' + NS + 'inp" data-act="lib-sort">'
      + [['updated', '最近更新'], ['added', '最近加入'], ['name', '按名称'], ['pages', '按页数']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.sort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '</div>'
      + '<p class="' + NS + 'hint">库里共 ' + S.docs.length + ' 份（归档 ' + S.stats.archived + ' 份）</p>'
      + '</section>')
    return out.join('')
  }

  function libList(ctx, S) {
    var list = docList(S)
    var out = []
    if (!S.docs.length) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'empty">'
        + '<b>文献库还是空的。</b><br>三步开始：① 点「选择 PDF」在本机抽文字层（这一步不需要 AI）；'
        + '② 选一份文献，打标签、写备注；③ 配好 AI 后点「AI 提炼」生成第一版档案。<br>'
        + '同一份讲义再提炼一次会生成新版本，旧版本不会被覆盖 —— 换侧重可以对比着看。</div></section>')
      return out.join('')
    }
    if (!list.length) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'empty">当前筛选下没有文献。'
        + '换个关键词，或把筛选切到「全部文献」'
        + (S.filter === 'archived' ? '。' : '；归档的文献要点「已归档」才看得到。') + '</div></section>')
      if (S.cur) out.push(docDetail(ctx, S, S.cur))
      return out.join('')
    }
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('books', '库') + ' 文献清单 · 命中 ' + list.length + ' 份</h4>'
      + '<span class="' + NS + 'hint">点标题选中；选中后可改名、打标签、写备注</span></div>'
      + '<div class="' + NS + 'list">')
    list.forEach(function (d) {
      var ds = docStatsOf(S, d)
      var on = S.cur && S.cur.id === d.id
      out.push('<div class="' + NS + 'item' + (on ? ' on' : '') + '">'
        + '<div class="' + NS + 'item-main">'
        + '<div class="' + NS + 'item-name">'
        + '<button class="' + NS + 'lnk" data-act="doc-open" data-v="' + esc(d.id) + '">' + esc(d.name) + '</button>'
        + (on ? chip('当前', 'acc') : '')
        + (d.archived ? chip('已归档', 'warn') : '')
        + (d.text ? '' : chip('无原文', 'warn'))
        + '</div>'
        + '<div class="' + NS + 'item-meta">' + esc(fmtTime(d.updatedAt)) + ' · ' + d.pagesCount + ' 页 · ' + d.chars + ' 字'
        + ' · 档案 ' + ds.versions + ' 版 · 批注 ' + ds.notes + ' 条'
        + (ds.runs ? ' · 自测 ' + ds.runs + ' 轮（最佳 ' + ds.best + '%）' : ' · 未自测')
        + '</div>'
        + '<div class="' + NS + 'item-meta">' + esc(textState(d))
        + (d.emptyPages.length ? ' · ' + d.emptyPages.length + ' 页无文字层' : '') + '</div>'
        + (d.tags.length ? '<div class="' + NS + 'chips">' + d.tags.map(function (t) { return chip(t) }).join('') + '</div>' : '')
        + (d.note ? '<div class="' + NS + 'item-note">' + esc(trunc(d.note, 100)) + '</div>' : '')
        + '</div>'
        + '<div class="' + NS + 'item-acts">'
        + btn('doc-archive', d.id, d.archived ? '恢复' : '归档', 'mini')
        + btn('doc-del', d.id, '删除', 'mini danger')
        + '</div></div>')
    })
    out.push('</div></section>')
    if (S.cur) out.push(docDetail(ctx, S, S.cur))
    else out.push('<section class="' + NS + 'card"><div class="' + NS + 'empty">点一份文献的标题选中它，这里会出现元信息、档案与批注入口。</div></section>')
    return out.join('')
  }

  function docDetail(ctx, S, d) {
    var ds = docStatsOf(S, d)
    var m = (S.meta && S.meta.id === d.id) ? S.meta : { id: d.id, name: d.name, tags: d.tags.join(' '), note: d.note }
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('fileText', '文') + ' 文献详情 · ' + esc(d.name) + '</h4>'
      + '<span class="' + NS + 'chips">' + chip(d.pagesCount + ' 页') + chip(d.chars + ' 字')
      + (d.archived ? chip('已归档', 'warn') : '') + '</span></div>')
    out.push('<div class="' + NS + 'grid2">')
    out.push('<div><div class="' + NS + 'lbl">名称</div>'
      + '<input class="' + NS + 'inp w100" data-act="meta-name" maxlength="80" value="' + esc(m.name) + '">'
      + '<div class="' + NS + 'lbl">标签（空格分隔，最多 ' + MAX_TAGS + ' 个）</div>'
      + '<input class="' + NS + 'inp w100" data-act="meta-tags" value="' + esc(m.tags) + '" placeholder="如 高数 强化 讲义">'
      + '<div class="' + NS + 'lbl">备注</div>'
      + '<textarea class="' + NS + 'inp ta" data-act="meta-note" maxlength="' + MAX_DOC_NOTE + '" placeholder="这份讲义用来干什么、读到哪、下次从哪继续">' + esc(m.note) + '</textarea>'
      + '<div class="' + NS + 'acts">' + btn('doc-save', d.id, '保存元信息', 'pri') + btn('doc-reset', d.id, '还原') + '</div>'
      + '</div>')
    out.push('<div>'
      + row('加入时间', esc(fmtTime(d.addedAt)))
      + row('最近更新', esc(fmtTime(d.updatedAt)))
      + row('文字层', esc(textState(d)))
      + row('提炼档案', ds.versions + ' 版' + (ds.versions ? '（最新 v' + ds.latestVersion + '）' : ''))
      + row('批注', ds.notes + ' 条')
      + row('自测', ds.runs ? ds.runs + ' 轮 · 最佳 ' + ds.best + '% · 平均 ' + ds.avg + '%' : '还没有作答')
      + '<div class="' + NS + 'acts">'
      + btn('digest', null, '提炼新版本', '', !textOf(S, d))
      + btn('tab', 'notes', '加批注')
      + btn('tab', 'quiz', '去自测')
      + btn('export-doc', d.id, '导出本份')
      + '</div></div>')
    out.push('</div>')
    out.push(pageTable(d))
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 13. 视图 · 提炼档案 ══════════════ */

  function dgHead(ctx, S) {
    var cur = S.cur
    if (!cur) return hero(MARK_INLINE + ' 提炼档案', '还没有选中文献。先到「文献库」选一份带文字层的 PDF。')
    var list = digestsOf(S.digests, cur.id)
    var out = []
    out.push(hero(I('cpBrain', '炼') + ' 提炼档案 · ' + esc(cur.name),
      '共 <b>' + list.length + '</b> 版（每份最多留 ' + MAX_DIGESTS_PER_DOC + ' 版）。换侧重再提炼会生成<b>新版本</b>，'
      + '旧版本原样留着 —— 可以看两版之间多了什么、少了什么。'
      + (textOf(S, cur) ? '' : ' 这份文献的原文不在本机，暂时无法再提炼。')))
    out.push('<div class="' + NS + 'acts" style="margin-top:0">'
      + btn('digest', null, I('cpBrain', '炼') + ' AI 提炼新版本', 'pri', !textOf(S, cur))
      + btn('export-doc', cur.id, I('cpDownload', '导') + ' 导出本份')
      + btn('ask', null, '送教练追问', '', !list.length)
      + '</div>')
    if (!textOf(S, cur)) out.push(notice('warn', '原文没有留在本机（当时关掉了「留存文字层原文」，或这份是扫描件）。'
      + '已有档案还能看、能对比、能自测；要重新提炼，请再选一次同一份 PDF 解析。'))
    if (!aiReady(ctx)) out.push(notice('info', '<b>提炼需要 AI</b>本机解析、批注、自测、版本对比都不需要 AI；只有「提炼」这一步要先配好 AI 接口。'))
    if (S.err) out.push(notice('warn', esc(S.err)))
    if (S.busy) out.push(notice('info', esc(S.note || '处理中…')))
    return out.join('')
  }

  function dgBlocks(dg) {
    if (!dg) return ''
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('cpBrain', '炼') + ' v' + dg.version + ' · ' + esc(dg.kind) + '</h4>'
      + '<span class="' + NS + 'hint">' + esc(fmtTime(dg.at))
      + (dg.chars ? ' · 读 ' + dg.chars + ' 字' : '') + '</span></div>')
    out.push(blockList('核心考点', dg.points, false))
    out.push(blockList('关键公式', dg.formulas, true))
    out.push(blockList('易错点', dg.traps, false))
    if (dg.quiz.length) {
      out.push('<div class="' + NS + 'sec"><b>自测题（' + dg.quiz.length + '）</b>')
      dg.quiz.forEach(function (q, i) {
        out.push('<div class="' + NS + 'q"><div class="' + NS + 'q-t">' + (i + 1) + '. ' + tex(q.q) + '</div>'
          + '<details class="' + NS + 'q-a"><summary>看参考答案</summary><div>' + tex(q.a) + '</div></details></div>')
      })
      out.push('</div>')
    }
    if (!dg.points.length && !dg.formulas.length && !dg.traps.length) {
      out.push('<div class="' + NS + 'empty">这一版没有可显示的内容。</div>')
    }
    out.push('</section>')
    return out.join('')
  }

  function cmpCard(S, list) {
    if (list.length < 2) {
      return '<section class="' + NS + 'card"><h4>' + I('cpCopy', '比') + ' 版本对比</h4>'
        + '<div class="' + NS + 'empty">只有一版，没有可对比的对象。换一个侧重再提炼一次，就会出现第二版。</div></section>'
    }
    function opts(sel) {
      return list.map(function (d) {
        return '<option value="' + esc(d.id) + '"' + (d.id === sel ? ' selected' : '') + '>v' + d.version
          + ' · ' + esc(fmtTime(d.at)) + ' · ' + esc(d.kind) + '</option>'
      }).join('')
    }
    return '<section class="' + NS + 'card"><h4>' + I('cpCopy', '比') + ' 版本对比</h4>'
      + '<div class="' + NS + 'bar">'
      + '<select class="' + NS + 'inp" data-act="cmp-a">' + opts(S.dgA) + '</select>'
      + '<span class="' + NS + 'hint">对比到</span>'
      + '<select class="' + NS + 'inp" data-act="cmp-b">' + opts(S.dgB) + '</select>'
      + btn('cmp-run', null, '看差异', 'pri')
      + '</div>'
      + '<p class="' + NS + 'hint">按去掉空白的原文比对：同一条换了换行或标点不算变化；'
      + '条目变少不一定是漏读，可能是这一版判断更严。</p>'
      + '</section>'
  }

  function diffRow(label, dx) {
    var out = ['<div class="' + NS + 'diff"><div class="' + NS + 'diff-hd"><b>' + esc(label) + '</b>'
      + '<span>' + chip('新增 ' + dx.added.length, 'ok') + chip('消失 ' + dx.removed.length, 'warn')
      + chip('两版都有 ' + dx.kept.length) + '</span></div>']
    if (dx.added.length) {
      out.push('<div class="' + NS + 'diff-add">' + dx.added.slice(0, 5).map(function (x) {
        return '+ ' + esc(trunc(x, 72))
      }).join('<br>') + '</div>')
    }
    if (dx.removed.length) {
      out.push('<div class="' + NS + 'diff-del">' + dx.removed.slice(0, 5).map(function (x) {
        return '- ' + esc(trunc(x, 72))
      }).join('<br>') + '</div>')
    }
    if (!dx.added.length && !dx.removed.length) {
      out.push('<div class="' + NS + 'hint">这一项两版一致（' + dx.kept.length + ' 条）。</div>')
    }
    out.push('</div>')
    return out.join('')
  }

  function diffCard(S, cmp) {
    var a = findDigest(S.digests, cmp.a)
    var b = findDigest(S.digests, cmp.b)
    if (!a || !b) return ''
    var d = cmp.diff
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('cpCopy', '差') + ' v' + a.version + ' → v' + b.version + '</h4>'
      + '<span class="' + NS + 'hint">' + esc(fmtTime(a.at)) + ' → ' + esc(fmtTime(b.at)) + '</span></div>')
    out.push(diffRow('核心考点', d.points))
    out.push(diffRow('关键公式', d.formulas))
    out.push(diffRow('易错点', d.traps))
    var qd = d.quiz.to - d.quiz.from
    out.push('<div class="' + NS + 'row"><span>自测题</span><b>' + d.quiz.from + ' → ' + d.quiz.to
      + (qd === 0 ? '（数量不变）' : '（' + (qd > 0 ? '多' : '少') + ' ' + Math.abs(qd) + ' 道）') + '</b></div>')
    out.push('<p class="' + NS + 'hint">“新增”是 v' + b.version + ' 才出现的；“消失”是 v' + a.version
      + ' 有、这一版没写。AI 每次都只写原文真实出现的内容，删减不代表读漏。</p>')
    out.push('</section>')
    return out.join('')
  }

  function dgList(ctx, S) {
    var cur = S.cur
    if (!cur) return '<section class="' + NS + 'card"><div class="' + NS + 'empty">先在「文献库」选一份文献。</div></section>'
    var list = digestsOf(S.digests, cur.id)
    var out = []
    if (!list.length) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'empty">这份文献还没有提炼档案。'
        + (textOf(S, cur)
          ? '点上面的「AI 提炼新版本」，AI 会按「' + esc(S.cfg.kind) + '」读一遍文字层。'
          : '原文没留存，无法提炼；重新选一次这份 PDF 解析即可。')
        + '</div></section>')
      return out.join('')
    }
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('list', '档') + ' 版本（点一行查看）</h4>'
      + '<span class="' + NS + 'hint">旧版不会被覆盖；最多留 ' + MAX_DIGESTS_PER_DOC + ' 版</span></div>'
      + '<div class="' + NS + 'vers">')
    list.forEach(function (dg) {
      var on = dg.id === S.dgSel
      out.push('<div class="' + NS + 'ver' + (on ? ' on' : '') + '">'
        + '<button class="' + NS + 'lnk" data-act="dg-view" data-v="' + esc(dg.id) + '">v' + dg.version + '</button>'
        + '<span class="' + NS + 'ver-meta">' + esc(fmtTime(dg.at)) + ' · ' + esc(dg.kind)
        + ' · 考点 ' + dg.points.length + ' / 公式 ' + dg.formulas.length
        + ' / 易错 ' + dg.traps.length + ' / 题 ' + dg.quiz.length + '</span>'
        + btn('dg-del', dg.id, '删', 'mini danger')
        + '</div>')
    })
    out.push('</div></section>')
    var sel = findDigest(list, S.dgSel) || list[0]
    out.push(dgBlocks(sel))
    out.push(cmpCard(S, list))
    if (S.cmp) out.push(diffCard(S, S.cmp))
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('quiz', '测') + ' 这一版的自测</h4>'
      + '<span class="' + NS + 'hint">v' + sel.version + ' 有 ' + sel.quiz.length + ' 道题</span></div>'
      + (sel.quiz.length
        ? '<div class="' + NS + 'acts" style="margin-top:0">' + btn('quiz-set', sel.id, '用这一版出题自测', 'pri')
          + btn('tab', 'quiz', '打开自测页') + '</div>'
        : '<div class="' + NS + 'empty">这一版没有自测题（AI 可能没给出来）。换一版看看，或重新提炼一次。</div>')
      + '</section>')
    out.push(pageTable(cur))
    return out.join('')
  }

  /* ══════════════ 14. 视图 · 批注 ══════════════ */

  function notesFiltered(S) {
    var q = keyOf(S.noteQ)
    var docId = S.noteScope === 'all' ? '' : (S.cur ? S.cur.id : '')
    return S.notes.filter(function (n) {
      if (docId && n.docId !== docId) return false
      if (S.noteTag && n.tag !== S.noteTag) return false
      if (!q) return true
      var d = findDoc(S.docs, n.docId)
      return keyOf(n.text + ' ' + n.tag + ' ' + (d ? d.name : '')).indexOf(q) >= 0
    }).sort(function (a, b) { return b.createdAt - a.createdAt })
  }

  function noteCompose(ctx, S) {
    if (!S.cur) return '<section class="' + NS + 'card"><div class="' + NS + 'empty">先在「文献库」选一份文献，批注才有页码可标。</div></section>'
    var maxP = Math.max(1, S.cur.pagesCount || 1)
    return '<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('cpPlus', '+') + ' 加一条批注 · ' + esc(S.cur.name) + '</h4>'
      + '<span class="' + NS + 'hint">这份共 ' + S.cur.pagesCount + ' 页</span></div>'
      + '<div class="' + NS + 'bar">'
      + '<label class="' + NS + 'hint">第</label>'
      + '<input class="' + NS + 'inp" type="number" min="1" max="' + maxP + '" data-act="note-page" value="'
      + clamp(S.notePage, 1, maxP, 1) + '" style="width:78px">'
      + '<label class="' + NS + 'hint">页</label>'
      + '<select class="' + NS + 'inp" data-act="note-newtag">' + NOTE_TAGS.map(function (t) {
        return '<option value="' + esc(t) + '"' + (S.noteTagNew === t ? ' selected' : '') + '>' + esc(t) + '</option>'
      }).join('') + '</select>'
      + '<span class="' + NS + 'hint">最多 ' + MAX_NOTE_LEN + ' 字</span>'
      + '</div>'
      + '<textarea class="' + NS + 'inp ta" data-act="note-text" maxlength="' + MAX_NOTE_LEN
      + '" placeholder="例如：第 3 步为什么可以把 n 换成 n-1？">' + esc(S.noteText) + '</textarea>'
      + '<div class="' + NS + 'acts">' + btn('note-add', null, '记下来', 'pri')
      + btn('note-clear', null, '清空输入') + '</div>'
      + '</section>'
  }

  function notesHead(ctx, S) {
    var out = []
    out.push(hero(I('notePen', '注') + ' 批注',
      '逐页记下疑问、重点、例子、公式；可以按标签筛、按关键词搜，也能整份导出成 Markdown。'
      + '批注只存本机，不进 Store 主集合。'))
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="note-q" placeholder="搜批注内容 / 文献名" value="' + esc(S.noteQ) + '" style="flex:1;min-width:170px">'
      + '<select class="' + NS + 'inp" data-act="note-scope">'
      + [['cur', '当前文献'], ['all', '全部文献']].map(function (x) {
        return '<option value="' + x[0] + '"' + (S.noteScope === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'
      }).join('')
      + '</select>'
      + '<select class="' + NS + 'inp" data-act="note-tag">'
      + '<option value="">全部标签</option>'
      + NOTE_TAGS.map(function (t) {
        return '<option value="' + esc(t) + '"' + (S.noteTag === t ? ' selected' : '') + '>' + esc(t) + '</option>'
      }).join('')
      + '</select>'
      + btn('note-export', null, '导出批注 Markdown')
      + '</div></section>')
    out.push(noteCompose(ctx, S))
    return out.join('')
  }

  function notesList(ctx, S) {
    var list = notesFiltered(S)
    var out = []
    if (!S.notes.length) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'empty">还没有任何批注。'
        + (S.cur ? '在上面选页码、写一句、点「记下来」。' : '先在「文献库」选一份文献。') + '</div></section>')
      return out.join('')
    }
    if (!list.length) {
      out.push('<section class="' + NS + 'card"><div class="' + NS + 'empty">没有匹配的批注。'
        + '清掉关键词，或把标签切到「全部标签」'
        + (S.noteScope === 'cur' ? '，或把范围切到「全部文献」' : '') + '。</div></section>')
      return out.join('')
    }
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('notePen', '注') + ' 批注 · 命中 ' + list.length + ' 条</h4>'
      + '<span class="' + NS + 'hint">按时间倒序</span></div><div class="' + NS + 'list">')
    list.forEach(function (n) {
      var d = findDoc(S.docs, n.docId)
      out.push('<div class="' + NS + 'item"><div class="' + NS + 'item-main">'
        + '<div class="' + NS + 'chips">' + chip('第 ' + n.page + ' 页', 'acc') + chip(n.tag, tagCls(n.tag))
        + (S.noteScope === 'all' && d ? chip(d.name) : '') + '</div>'
        + '<div class="' + NS + 'item-note" style="white-space:pre-wrap">' + esc(n.text) + '</div>'
        + '<div class="' + NS + 'item-meta">' + esc(fmtTime(n.createdAt)) + '</div>'
        + '</div><div class="' + NS + 'item-acts">' + btn('note-del', n.id, '删', 'mini danger') + '</div></div>')
    })
    out.push('</div></section>')
    return out.join('')
  }

  /* ══════════════ 15. 视图 · 自测 ══════════════ */

  function runCard(S) {
    var dg = findDigest(S.digests, S.run.digestId)
    if (!dg) {
      return '<section class="' + NS + 'card"><div class="' + NS + 'empty">这一版档案已经不在了，重新开始一轮自测。</div></section>'
    }
    var answered = 0, right = 0
    Object.keys(S.run.answers).forEach(function (k) {
      answered++
      if (S.run.answers[k]) right++
    })
    var out = ['<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('quiz', '答') + ' 正在自测 · v' + dg.version + '（' + esc(dg.kind) + '）</h4>'
      + '<span class="' + NS + 'hint">已答 ' + answered + '/' + dg.quiz.length
      + (answered ? ' · 当前 ' + right + ' 对' : '') + '</span></div>'
      + '<div class="' + NS + 'prog"><i style="width:' + Math.round(answered / Math.max(1, dg.quiz.length) * 100) + '%"></i></div>']
    dg.quiz.forEach(function (q, i) {
      var v = S.run.answers[i]
      var has = (v === 0 || v === 1)
      out.push('<div class="' + NS + 'q"><div class="' + NS + 'q-t">' + (i + 1) + '. ' + tex(q.q) + '</div>'
        + '<details class="' + NS + 'q-a"><summary>看参考答案（先自己写）</summary><div>' + tex(q.a) + '</div></details>'
        + '<div class="' + NS + 'acts" style="margin-top:6px">'
        + '<button class="' + NS + 'btn mini' + (has && v === 1 ? ' pri' : '') + '" data-act="quiz-ans" data-v="' + i + ':1">我答对了</button>'
        + '<button class="' + NS + 'btn mini' + (has && v === 0 ? ' pri' : '') + '" data-act="quiz-ans" data-v="' + i + ':0">答错了</button>'
        + '</div></div>')
    })
    out.push('<div class="' + NS + 'acts">'
      + btn('quiz-submit', null, '提交本轮（' + answered + '/' + dg.quiz.length + '）', 'pri')
      + btn('quiz-cancel', null, '放弃本轮')
      + '</div>')
    out.push('<p class="' + NS + 'hint">提交后这一轮会记进历史：得分只算已作答的题，没答的题不算错。</p>')
    out.push('</section>')
    return out.join('')
  }

  function quizHead(ctx, S) {
    var cur = S.cur
    if (!cur) return hero(I('quiz', '测') + ' 自测', '还没有选中文献。先到「文献库」选一份，再挑一版有题目的档案。')
    var list = digestsOf(S.digests, cur.id)
    var qlist = list.filter(hasQuiz)
    var out = []
    out.push(hero(I('quiz', '测') + ' 自测 · ' + esc(cur.name),
      '从某一版档案的题目出题，一题一题点「答对 / 答错」，一轮结束记一次成绩。'
      + '正确率只统计点过的题，未作答不按猜的算。'
      + (qlist.length
        ? ' 有题目的版本：' + qlist.map(function (d) { return 'v' + d.version }).join('、') + '。'
        : ' 这份文献还没有带题目的档案。')))
    if (S.run) {
      out.push('<div class="' + NS + 'acts" style="margin-top:0">'
        + btn('quiz-submit', null, '提交本轮', 'pri')
        + btn('quiz-cancel', null, '放弃本轮') + '</div>')
    } else {
      out.push('<div class="' + NS + 'bar" style="margin-top:0">'
        + (qlist.length
          ? '<select class="' + NS + 'inp" data-act="quiz-digest">' + qlist.map(function (d) {
            return '<option value="' + esc(d.id) + '"' + (d.id === S.quizDigestId ? ' selected' : '') + '>v'
              + d.version + ' · ' + esc(fmtTime(d.at)) + ' · ' + d.quiz.length + ' 道</option>'
          }).join('') + '</select>'
          : '<span class="' + NS + 'hint">没有可出的题</span>')
        + btn('quiz-start', null, '开始一轮自测', 'pri', !qlist.length)
        + '</div>')
    }
    return out.join('')
  }

  function runHistory(S, cur) {
    var runs = runsOf(S.quizLog, cur.id)
    var out = []
    if (!runs.length) {
      out.push('<section class="' + NS + 'card"><h4>' + I('list', '史') + ' 自测历史</h4>'
        + '<div class="' + NS + 'empty">还没有作答记录。做完一轮并提交，这里会出现得分与走势。</div></section>')
      return out.join('')
    }
    var best = 0, sum = 0, tries = 0, rights = 0
    runs.forEach(function (r) {
      if (r.score > best) best = r.score
      sum += r.score
      tries += r.answers.length
      rights += runRight(r)
    })
    var avg = Math.round(sum / runs.length)
    var acc = tries ? Math.round(rights / tries * 100) : 0
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>'
      + I('list', '史') + ' 自测历史 · ' + runs.length + ' 轮</h4>'
      + '<span class="' + NS + 'hint">最佳 ' + best + '% · 平均 ' + avg + '% · 逐题正确率 ' + acc + '%</span></div>')
    var bars = runs.slice(0, 12).reverse().map(function (r) {
      return '<i style="height:' + Math.max(2, Math.round(r.score / 100 * 30)) + 'px" title="'
        + esc(fmtTime(r.at) + ' · ' + r.score + '%') + '"></i>'
    }).join('')
    out.push('<div class="' + NS + 'bars">' + bars + '</div>')
    out.push('<p class="' + NS + 'hint">最近 12 轮得分（左旧右新）。</p>')
    out.push('<table class="' + NS + 'table" style="margin-top:8px"><thead><tr><th>时间</th><th>版本</th><th>得分</th><th>作答</th><th></th></tr></thead><tbody>')
    runs.slice(0, 20).forEach(function (r) {
      var dg = findDigest(S.digests, r.digestId)
      out.push('<tr><td>' + esc(fmtTime(r.at)) + '</td><td>' + (dg ? ('v' + dg.version + ' · ' + esc(dg.kind)) : '（该版本已删除）')
        + '</td><td>' + r.score + '%</td><td>' + runRight(r) + ' / ' + r.answers.length
        + '</td><td>' + btn('quiz-del', r.id, '删', 'mini danger') + '</td></tr>')
    })
    out.push('</tbody></table>')
    if (runs.length > 20) out.push('<p class="' + NS + 'hint">只列最近 20 轮。</p>')
    out.push('<div class="' + NS + 'acts">' + btn('quiz-reset', null, '清空这份文献的自测记录', 'danger') + '</div>')
    out.push('</section>')
    return out.join('')
  }

  function quizList(ctx, S) {
    var cur = S.cur
    if (!cur) return '<section class="' + NS + 'card"><div class="' + NS + 'empty">先在「文献库」选一份文献。</div></section>'
    var out = []
    out.push(S.run ? runCard(S) : quizIntroCard(S))
    out.push(runHistory(S, cur))
    return out.join('')
  }
  function quizIntroCard(S) {
    var qlist = digestsOf(S.digests, S.cur.id).filter(hasQuiz)
    if (!qlist.length) {
      return '<section class="' + NS + 'card"><div class="' + NS + 'empty">这一份还没有可出的题。'
        + '一是还没提炼；二是提炼了但 AI 没给 quiz。去「提炼档案」看看，必要时重新提炼一次。</div></section>'
    }
    return '<section class="' + NS + 'card"><h4>' + I('quiz', '测') + ' 怎么算成绩</h4>'
      + '<p class="' + NS + 'hint" style="margin:0">一轮 = 一次提交。每题点「我答对了 / 答错了」，'
      + '没点的题不算进这一轮。得分 = 答对题数 / 已作答题数。'
      + '同一个版本可以做多轮，历史里看得到正确率有没有真的在涨。</p></section>'
  }

  /* ══════════════ 16. 视图 · 导入 / 导出 ══════════════ */

  function dataHead(ctx, S) {
    return hero(I('cpDownload', '换') + ' 导入 / 导出',
      'JSON 是唯一能回环的格式：导出的备份粘回来可以继续用，按 id 合并（同 id 覆盖、新 id 追加）。'
      + 'Markdown 是给人看的报告，不能导回来。所有文件都在本机生成，不上传。')
      + '<div class="' + NS + 'acts" style="margin-top:0">'
      + btn('export-json', null, '导出 JSON 全量备份', 'pri', !S.docs.length)
      + btn('export-lib', null, '导出文献库报告', '', !S.docs.length)
      + btn('export-doc', S.cur ? S.cur.id : null, '导出当前文献报告', '', !S.cur)
      + '</div>'
  }

  function usageCard(S) {
    var perDoc = {}
    S.digests.forEach(function (d) { perDoc[d.docId] = (perDoc[d.docId] || 0) + 1 })
    var maxV = 0
    Object.keys(perDoc).forEach(function (k) { if (perDoc[k] > maxV) maxV = perDoc[k] })
    return '<section class="' + NS + 'card"><h4>' + I('barChart', '量') + ' 本机占用与上限</h4>'
      + row('文献', S.docs.length + ' / ' + MAX_DOCS)
      + row('提炼档案', S.digests.length + ' / ' + MAX_DIGESTS + '（单份最多 ' + maxV + ' / ' + MAX_DIGESTS_PER_DOC + ' 版）')
      + row('批注', S.notes.length + ' / ' + MAX_NOTES + '（单份最多 ' + MAX_NOTES_PER_DOC + ' 条）')
      + row('自测轮次', S.quizLog.length + ' / ' + MAX_RUNS)
      + row('单份原文留存', '最多 ' + MAX_FEED + ' 字')
      + '<p class="' + NS + 'hint" style="margin:8px 0 0">超出上限时按时间丢最旧的；'
      + '删文献会连它的档案/批注/作答一起走（可撤销）。</p></section>'
  }

  function dataList(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('cpDownload', '出') + ' 导出</h4>'
      + '<p class="' + NS + 'hint" style="margin:0 0 8px">'
      + '全量备份包含文献、档案、批注、自测记录，以及每份文献保留下来的文字层。'
      + '报告是可读的 Markdown，适合打印或贴进笔记。</p>'
      + '<div class="' + NS + 'acts" style="margin-top:0">'
      + btn('export-json', null, 'JSON 全量（' + S.docs.length + ' 份文献 / ' + S.digests.length + ' 版档案）', 'pri', !S.docs.length)
      + btn('export-lib', null, '文献库报告 Markdown', '', !S.docs.length)
      + btn('export-doc', S.cur ? S.cur.id : null, '当前文献报告', '', !S.cur)
      + btn('note-export', null, '批注 Markdown', '', !S.notes.length)
      + '</div></section>')
    out.push('<section class="' + NS + 'card"><h4>' + I('cpCopy', '入') + ' 从备份合并</h4>'
      + '<p class="' + NS + 'hint" style="margin:0 0 8px">把「导出 JSON 全量备份」得到的文件内容粘到下面。'
      + '按 id 合并：同 id 覆盖，新 id 追加；新备份里没带原文时，本机已有的原文会保留。</p>'
      + '<textarea class="' + NS + 'inp ta" data-act="imp-json" placeholder=\'{"schema":3,"docs":[...],"digests":[...],"notes":[...],"quizLog":[...]}\' style="min-height:110px">'
      + esc(S.impJson) + '</textarea>'
      + '<div class="' + NS + 'acts">' + btn('imp-run', null, '解析并合并', 'pri')
      + '<span class="' + NS + 'hint">合并不会删本机已有数据</span></div>'
      + (S.impMsg ? notice(S.impOk ? 'good' : 'warn', esc(S.impMsg)) : '')
      + '</section>')
    out.push(usageCard(S))
    out.push('<section class="' + NS + 'card"><h4>' + I('warn', '!') + ' 危险区</h4>'
      + '<p class="' + NS + 'hint" style="margin:0">清空会删掉文献、档案、批注、自测记录（含留存原文），'
      + '<b>不能撤销</b>。清空前建议先导出 JSON。</p>'
      + (S.pendingClear
        ? '<div class="' + NS + 'acts">' + btn('clear-confirm', null, '确认清空全部数据', 'danger pri')
          + btn('clear-cancel', null, '取消') + '</div>'
          + notice('warn', '这是最后一次确认：点下去就没了。')
        : '<div class="' + NS + 'acts">' + btn('clear-all', null, '清空全部数据', 'danger') + '</div>')
      + '</section>')
    return out.join('')
  }

  /* ══════════════ 17. 视图 · 设置 ══════════════ */

  function configHead(ctx, S) {
    return hero(I('settings', '设') + ' 设置',
      '解析与提炼的参数走插件中心同一份配置（ctx.config）；界面偏好存在本机。'
      + '下面每一条都写清默认值与影响范围，不明白的先别动。')
  }

  function configList(ctx, S) {
    var c = S.cfg
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('ruler', '参') + ' 提炼设置</h4>'
      + '<div class="' + NS + 'field"><label>单次最多读几页</label>'
      + '<input class="' + NS + 'inp" type="number" min="1" max="200" step="1" value="' + c.pages + '" data-act="cfg-pages" style="width:84px"></div>'
      + '<div class="' + NS + 'field"><label>提炼侧重</label><select class="' + NS + 'inp" data-act="cfg-kind">'
      + KINDS.map(function (k) {
        return '<option value="' + esc(k) + '"' + (c.kind === k ? ' selected' : '') + '>' + esc(k) + '</option>'
      }).join('')
      + '</select></div>'
      + '<p class="' + NS + 'hint" style="margin:8px 0 0">大讲义先读前 N 页（默认 12；全书请分次读）。'
      + '换侧重再提炼会生成新版本，旧版本不会被覆盖 —— 所以可以放心改。</p></section>')
    out.push('<section class="' + NS + 'card"><h4>' + I('settings', '行') + ' 本机行为</h4>'
      + '<div class="' + NS + 'field"><label>解析后自动存入文献库</label>'
      + '<button class="' + NS + 'btn' + (c.autoSave ? ' pri' : '') + '" data-act="cfg-auto">'
      + (c.autoSave ? '已开启' : '已关闭') + '</button></div>'
      + '<div class="' + NS + 'field"><label>留存文字层原文（便于重新提炼）</label>'
      + '<button class="' + NS + 'btn' + (c.keepText ? ' pri' : '') + '" data-act="cfg-text">'
      + (c.keepText ? '留存' : '不留存') + '</button></div>'
      + '<div class="' + NS + 'field"><label>显示常驻摘要面板</label>'
      + '<button class="' + NS + 'btn' + (c.showPanel ? ' pri' : '') + '" data-act="cfg-panel">'
      + (c.showPanel ? '显示' : '隐藏') + '</button></div>'
      + '<p class="' + NS + 'hint" style="margin:8px 0 0">关掉「自动存入」后，解析完会先问你存不存；'
      + '关掉「留存原文」后，本次会话仍能提炼一次，但关掉页面就不能再提炼了 —— 档案本身会留下。</p></section>')
    out.push('<section class="' + NS + 'card"><h4>' + I('lockN', '界') + ' 能力边界与隐私</h4>'
      + '<p class="' + NS + 'hint" style="margin:0;line-height:1.9">'
      + '· 解析完全在本机（window.PdfKit → pdf.js + 独立 worker），文件不上传、不联网；<br>'
      + '· 只读文字层：扫描件/图片版读不到就如实说读不到，不猜、不编；<br>'
      + '· AI 提炼只在点按钮后，把截取的前 ' + MAX_FEED + ' 字发给已配置的 AI 接口；<br>'
      + '· AI 失败会原样报错，不会拿空结果冒充成功；<br>'
      + '· 送教练追问走站内 Copilot，只带文件名、页数与前两条考点，不带整份 PDF；<br>'
      + '· 全部数据存本机插件数据（ctx.data），不进 Store 主集合、不参与云同步。'
      + '换设备要迁移就用「导出 JSON」再在新设备「导入」。</p></section>')
    out.push('<section class="' + NS + 'card"><h4>' + I('helpCircle', '?') + ' 关于</h4>'
      + row('插件', '文献库（PDF 精读提炼）')
      + row('版本', VERSION + '（数据格式 v' + SCHEMA + '）')
      + row('本机数据', S.docs.length + ' 份文献 · ' + S.digests.length + ' 版档案 · '
        + S.notes.length + ' 条批注 · ' + S.quizLog.length + ' 轮自测')
      + '<p class="' + NS + 'hint" style="margin:8px 0 0">'
      + 'v3 起同一份讲义可以留多版提炼档案；v2 的数据在首次打开时已自动迁移，不会丢。</p></section>')
    return out.join('')
  }

  var VIEWS = [
    { k: 'library', t: '文献库', head: libHead, list: libList },
    { k: 'digest', t: '提炼档案', head: dgHead, list: dgList },
    { k: 'notes', t: '批注', head: notesHead, list: notesList },
    { k: 'quiz', t: '自测', head: quizHead, list: quizList },
    { k: 'data', t: '导入导出', head: dataHead, list: dataList },
    { k: 'config', t: '设置', head: configHead, list: configList }
  ]

  function viewOf(k) {
    for (var i = 0; i < VIEWS.length; i++) if (VIEWS[i].k === k) return VIEWS[i]
    return VIEWS[0]
  }

  /* ══════════════ 18. 核心流程：本机解析 / AI 提炼 / 送教练 ══════════════ */

  function pickPdf(ctx, S, root) {
    if (S.busy) return
    if (!hasKit()) {
      S.err = '当前版本没有 window.PdfKit（PDF 本地解析能力未注册）。请更新到含 pdfPluginBridge 的版本后重试。'
      render(root, ctx, S)
      return
    }
    S.err = ''
    window.PdfKit.pick().then(function (f) {
      return readAll(ctx, S, root, f)
    }).catch(function (e) {
      var m = errText(e)
      if (m.indexOf('未选择文件') >= 0) return   // 用户取消 → 静默
      S.err = '打开 PDF 失败：' + m
      S.busy = false
      S.note = ''
      render(root, ctx, S)
    })
  }

  function readAll(ctx, S, root, f) {
    S.busy = true; S.err = ''; S.note = '正在本地解析《' + f.name + '》…'
    render(root, ctx, S)
    var p = window.PdfKit.open(f.data)
    return p.then(function (doc) {
      var maxPages = clamp(ctx.config('pages'), 1, 200, 12)
      S.note = '共 ' + doc.numPages + ' 页，读取前 ' + Math.min(maxPages, doc.numPages) + ' 页…'
      render(root, ctx, S)
      return window.PdfKit.docText(doc, {
        to: maxPages,
        onPage: function (pg, done, total) {
          S.note = '抽取文字层 ' + done + '/' + total + ' 页…'
          render(root, ctx, S)
        }
      }).then(function (r) {
        try { if (doc && doc.destroy) doc.destroy() } catch (e) { }
        return r
      })
    }).then(function (r) {
      var full = String((r && r.text) || '')
      var clipped = full.length > MAX_FEED
      var fullText = clipped ? full.slice(0, MAX_FEED) : full
      var keep = cfgGet(ctx).keepText
      var pagesMeta = (r && Array.isArray(r.pages) ? r.pages : []).slice(0, MAX_PAGE_ROWS).map(function (pg) {
        var t = String((pg && pg.text) || '')
        return { n: num(pg && pg.n, 0), hasText: !!t.trim(), chars: t.length, prev: flat(t).slice(0, 48) }
      })
      var t0 = now()
      var docObj = {
        id: docId(f.name, t0),
        name: flat(f.name) || '未命名 PDF',
        pagesCount: (r && Array.isArray(r.pages)) ? r.pages.length : 0,
        addedAt: t0,
        updatedAt: t0,
        tags: [],
        note: '',
        chars: full.length,
        emptyPages: (r && Array.isArray(r.emptyPages)) ? r.emptyPages : [],
        clipped: clipped,
        text: keep ? fullText : '',
        pagesMeta: pagesMeta
      }
      S.busy = false; S.note = ''
      if (!keep) S.sessionText[docObj.id] = fullText

      if (!full.replace(/\s/g, '').length) {
        S.err = '这份 PDF 的文字层是空的（扫描件/图片版）。可以换一份带文字层的 PDF，或用「题核析鉴 / 拍照」读图版页面。'
        S.parsed = null
        S.dup = null
        render(root, ctx, S)
        return
      }

      if (!cfgGet(ctx).autoSave) {
        S.parsed = { doc: docObj }
        S.dup = null
        render(root, ctx, S)
        return
      }

      var dup = dupDocs(S.docs, docObj.name, docObj.pagesCount)
      if (dup) {
        S.dup = { doc: docObj, existingId: dup.id }
        S.parsed = null
        render(root, ctx, S)
        return
      }
      docAdd(ctx, docObj)
      S.curId = docObj.id
      keepSet(ctx, K_LAST_ID, docObj.id)
      refresh(ctx, S, true)
      toast(ctx, '已存入文献库：' + docObj.name + '（' + docObj.pagesCount + ' 页）', 'success')
      render(root, ctx, S)
    }).catch(function (e) {
      S.busy = false; S.note = ''
      S.err = '解析失败：' + errText(e)
      render(root, ctx, S)
    })
  }

  function runDigest(ctx, S, root) {
    if (S.busy) return
    var cur = S.cur
    if (!cur) {
      S.err = '还没有选中文献。先在「文献库」选一份带文字层的 PDF。'
      render(root, ctx, S)
      return
    }
    var text = textOf(S, cur)
    if (!text) {
      S.err = '这份文献的原文没有留在本机（当时关掉了「留存文字层原文」，或它是扫描件）。'
        + '再选一次同一份 PDF 解析即可重新提炼；已有档案不受影响。'
      render(root, ctx, S)
      return
    }
    if (!ctx.ai.has()) {
      S.err = '还没配置 AI：去「设置 → AI 接口」填好后再点提炼（PDF 解析本身不需要 AI）。'
      render(root, ctx, S)
      return
    }
    S.busy = true; S.err = ''; S.note = 'AI 正在读这 ' + cur.pagesCount + ' 页…'
    render(root, ctx, S)
    var kind = String(ctx.config('kind') || '考点为主')
    /* ★ 以下 sys / usr 提示词口径与 v1.1 原文逐字一致，不许改写 */
    var sys = '你是考研讲义精读助手。只输出 JSON 本身，不要前言、不要后记。数学公式一律用 $...$ 包裹。'
      + '文字来自 PDF 文字层，公式可能是带 ^{} _{} 的近似转写 —— 遇到残缺的记号按语义补齐，但不要编造原文没有的内容。'
    var usr = '下面是讲义《' + cur.name + '》第 1-' + cur.pagesCount + ' 页的文字层内容：\n\n' + text
      + '\n\n请按「' + kind + '」的侧重提炼，只输出 JSON：'
      + '{"points":["核心考点，≤6 条，每条≤40字"],"formulas":["关键公式，≤6 条，用 $...$"],"traps":["易错点，≤5 条"],'
      + '"quiz":[{"q":"一道自测题","a":"参考答案与关键步骤"}]}'
      + '。要求：quiz 给 3 道、由易到难；points/formulas/traps 里只写这份讲义**真实出现**的内容，原文没有就少写几条，不许凑数。'
    ctx.ai.json(sys, usr, { ctx: 'plugin.ai' }).then(function (r) {
      var d = (r && typeof r === 'object') ? r : {}
      d.points = Array.isArray(d.points) ? d.points : []
      d.formulas = Array.isArray(d.formulas) ? d.formulas : []
      d.traps = Array.isArray(d.traps) ? d.traps : []
      d.quiz = Array.isArray(d.quiz) ? d.quiz.slice(0, 5) : []
      d.kindName = kind
      if (!d.points.length && !d.formulas.length && !d.traps.length) {
        S.busy = false; S.note = ''
        S.err = 'AI 这次没给出可用的提炼结果（返回结构不完整）。可以再点一次「AI 提炼」，或先「送教练追问」看它怎么读。'
        render(root, ctx, S)
        return
      }
      var parsed = {
        points: strArr(d.points, MAX_POINTS),
        formulas: strArr(d.formulas, MAX_POINTS),
        traps: strArr(d.traps, MAX_POINTS),
        quiz: d.quiz
      }
      var saved = addDigest(ctx, cur.id, parsed, kind, text.length)
      S.dgSel = saved.digest.id
      S.cmp = null
      S.busy = false; S.note = ''
      ctx.log('PDF 文献库：' + cur.name + ' → v' + saved.digest.version
        + ' 考点 ' + parsed.points.length + ' / 公式 ' + parsed.formulas.length + ' / 易错 ' + parsed.traps.length)
      refresh(ctx, S)
      toast(ctx, '已生成 v' + saved.digest.version + '（旧版都留着，可对比）', 'success')
      render(root, ctx, S)
    }).catch(function (e) {
      S.busy = false; S.note = ''
      S.err = 'AI 提炼失败：' + errText(e) + '（PDF 已解析好，问题出在 AI 接口）'
      render(root, ctx, S)
    })
  }

  function askCoach(ctx, S) {
    var cur = S.cur
    var dg = latestDigest(S.digests, cur ? cur.id : '')
    if (!cur || !dg) return
    var first = (dg.points && dg.points[0]) || ''
    var q = '我刚用「文献库」读了讲义《' + cur.name + '》前 ' + cur.pagesCount + ' 页，提炼出的第一个考点是：' + first
      + '。别急着讲答案，先问我一个能检验我是否真懂的问题；我答完你再指出我漏了什么。'
    if (window.Copilot && typeof window.Copilot.open === 'function') {
      window.Copilot.open({ send: q })
    } else {
      ctx.Toast.show('教练面板还没就绪，稍后再试', 'warn', 2500)
    }
  }

  /* ══════════════ 19. Markdown 报告 / JSON 回环 ══════════════ */

  function digestMd(dg) {
    var out = []
    out.push('### v' + dg.version + ' · ' + dg.kind + ' · ' + fmtTime(dg.at))
    out.push('')
    function lines(title, arr) {
      if (!arr || !arr.length) return
      out.push('**' + title + '**')
      out.push('')
      arr.forEach(function (x) { out.push('- ' + x) })
      out.push('')
    }
    lines('核心考点', dg.points)
    lines('关键公式', dg.formulas)
    lines('易错点', dg.traps)
    if (dg.quiz && dg.quiz.length) {
      out.push('**自测题**')
      out.push('')
      dg.quiz.forEach(function (q, i) {
        out.push((i + 1) + '. ' + q.q)
        out.push('   - 参考答案：' + q.a)
      })
      out.push('')
    }
    return out.join('\n')
  }

  function docMd(S, doc, opt) {
    var o = opt || {}
    var dgs = digestsOf(S.digests, doc.id)
    var nts = notesOf(S.notes, doc.id)
    var runs = runsOf(S.quizLog, doc.id)
    var out = []
    out.push('# ' + doc.name + ' · 精读报告', '')
    out.push('> 生成时间：' + new Date().toLocaleString())
    out.push('> 本机解析 ' + doc.pagesCount + ' 页 · ' + doc.chars + ' 字 · 档案 ' + dgs.length + ' 版 · 批注 ' + nts.length + ' 条')
    out.push('')
    out.push('## 文献信息', '')
    out.push('- 名称：' + doc.name)
    out.push('- 页数 / 字数：' + doc.pagesCount + ' 页 / ' + doc.chars + ' 字')
    out.push('- 加入：' + fmtTime(doc.addedAt) + '　最近更新：' + fmtTime(doc.updatedAt))
    out.push('- 标签：' + (doc.tags.length ? doc.tags.join('、') : '（未打标签）'))
    out.push('- 备注：' + (doc.note || '（无）'))
    out.push('- 原文状态：' + textState(doc))
    if (doc.emptyPages.length) out.push('- 无文字层页：第 ' + doc.emptyPages.join('、') + ' 页')
    out.push('')
    if (dgs.length) {
      out.push('## 提炼档案（' + dgs.length + ' 版）', '')
      var show = o.all ? dgs : [dgs[0]]
      show.forEach(function (dg) { out.push(digestMd(dg)) })
    } else {
      out.push('## 提炼档案', '', '还没有提炼。', '')
    }
    if (nts.length) {
      out.push('## 批注（' + nts.length + ' 条）', '')
      nts.forEach(function (n) {
        out.push('### 第 ' + n.page + ' 页 · ' + n.tag)
        out.push('')
        out.push(n.text)
        out.push('')
      })
    }
    if (runs.length) {
      out.push('## 自测记录（' + runs.length + ' 轮）', '')
      out.push('| 时间 | 版本 | 得分 | 作答 |')
      out.push('|---|---|---|---|')
      runs.forEach(function (r) {
        var dg = findDigest(S.digests, r.digestId)
        out.push('| ' + fmtTime(r.at) + ' | ' + (dg ? 'v' + dg.version : '已删除') + ' | '
          + r.score + '% | ' + runRight(r) + ' / ' + r.answers.length + ' |')
      })
      out.push('')
    }
    if (o.withText && doc.text) {
      out.push('## 原文（文字层，前 ' + doc.text.length + ' 字）', '')
      out.push(doc.text)
    }
    return out.join('\n')
  }

  function libMd(S) {
    var st = S.stats
    var out = []
    out.push('# PDF 文献库 · 报告', '')
    out.push('> 生成时间：' + new Date().toLocaleString())
    out.push('')
    out.push('## 总览', '')
    out.push('- 文献：' + S.docs.length + ' 份（在用 ' + st.docs + ' / 归档 ' + st.archived + '）')
    out.push('- 提炼档案：' + st.versions + ' 版（已提炼 ' + st.digested + ' 份文献）')
    out.push('- 批注：' + st.notes + ' 条')
    out.push('- 自测：' + st.runs + ' 轮 · ' + st.tries + ' 次作答'
      + (st.accuracy === null ? '（还没有作答记录，正确率无法计算）' : '，正确率 ' + st.accuracy + '%'))
    out.push('')
    if (S.docs.length) {
      out.push('## 文献清单', '')
      out.push('| 文献 | 页 | 档案 | 批注 | 自测 | 最近更新 |')
      out.push('|---|---|---|---|---|---|')
      S.docs.forEach(function (d) {
        var ds = docStatsOf(S, d)
        out.push('| ' + d.name.replace(/\|/g, '\\|') + ' | ' + d.pagesCount + ' | ' + ds.versions
          + ' | ' + ds.notes + ' | ' + (ds.runs ? ds.runs + ' 轮' : '—') + ' | ' + fmtTime(d.updatedAt) + ' |')
      })
      out.push('')
      out.push('## 各文献最新一版要点', '')
      S.docs.forEach(function (d) {
        var dg = latestDigest(S.digests, d.id)
        out.push('### ' + d.name + (d.archived ? '（已归档）' : ''))
        out.push('')
        if (!dg) {
          out.push('还没有提炼。', '')
          return
        }
        out.push('v' + dg.version + ' · ' + dg.kind + ' · ' + fmtTime(dg.at))
        out.push('')
        if (dg.points.length) {
          out.push('**核心考点**', '')
          dg.points.forEach(function (p) { out.push('- ' + p) })
          out.push('')
        }
        if (dg.formulas.length) {
          out.push('**关键公式**', '')
          dg.formulas.forEach(function (p) { out.push('- ' + p) })
          out.push('')
        }
      })
    } else {
      out.push('文献库是空的，没有可报告的内容。', '')
    }
    return out.join('\n')
  }

  function notesMd(S, scope) {
    var list = notesFiltered(S)
    var out = []
    out.push('# 批注 · ' + (scope === 'all' ? '全部文献' : (S.cur ? S.cur.name : '当前文献')), '')
    out.push('> 生成时间：' + new Date().toLocaleString() + ' · 共 ' + list.length + ' 条')
    out.push('')
    if (!list.length) {
      out.push('没有批注。', '')
      return out.join('\n')
    }
    var lastDoc = ''
    list.forEach(function (n) {
      var d = findDoc(S.docs, n.docId)
      var dn = d ? d.name : '（文献已删除）'
      if (dn !== lastDoc) {
        out.push('## ' + dn, '')
        lastDoc = dn
      }
      out.push('### 第 ' + n.page + ' 页 · ' + n.tag + ' · ' + fmtTime(n.createdAt))
      out.push('')
      out.push(n.text)
      out.push('')
    })
    return out.join('\n')
  }

  function payloadJson(S) {
    return JSON.stringify({
      plugin: PID, version: VERSION, schema: SCHEMA,
      exportedAt: new Date().toISOString(),
      counts: {
        docs: S.docs.length, digests: S.digests.length,
        notes: S.notes.length, quizLog: S.quizLog.length
      },
      limits: {
        docs: MAX_DOCS, feed: MAX_FEED, digestsPerDoc: MAX_DIGESTS_PER_DOC,
        notesPerDoc: MAX_NOTES_PER_DOC, runs: MAX_RUNS
      },
      docs: S.docs, digests: S.digests, notes: S.notes, quizLog: S.quizLog
    }, null, 2)
  }

  function download(ctx, name, text, mime) {
    if (!ctx || !ctx.api || typeof ctx.api.download !== 'function') {
      toast(ctx, '这个环境没有下载能力，导不出来', 'warn')
      return false
    }
    try {
      ctx.api.download(name, text, mime)
      return true
    } catch (e) {
      toast(ctx, '导出失败：' + errText(e), 'danger')
      return false
    }
  }

  /**
   * 按 id 合并备份。规则写死在这里，避免"导入一次改一处"：
   *   · 同 id 覆盖、新 id 追加；
   *   · 文献：新备份没带原文时保留本机原文（原文是最贵的，不能因为备份瘦身就丢）；
   *   · 档案：同文献同 version 但 id 不同 → 给导入的那版重新编号，避免出现两个 v3。
   */
  function importJSON(ctx, raw) {
    var txt = String(raw == null ? '' : raw).trim()
    if (!txt) return { ok: false, msg: '还是空的 —— 把 JSON 内容粘进来。' }
    var obj = null
    try { obj = JSON.parse(txt) } catch (e) {
      return { ok: false, msg: 'JSON 解析失败：' + errText(e).slice(0, 90) }
    }
    var inDocs = obj && Array.isArray(obj.docs) ? obj.docs : (Array.isArray(obj) ? obj : null)
    if (!inDocs) return { ok: false, msg: '结构不对：需要 {"docs":[...],"digests":[...],"notes":[...],"quizLog":[...]}，或直接一份文献数组。' }
    var inDgs = (obj && Array.isArray(obj.digests)) ? obj.digests : []
    var inNts = (obj && Array.isArray(obj.notes)) ? obj.notes : []
    var inRuns = (obj && Array.isArray(obj.quizLog)) ? obj.quizLog : []

    var docs = docsGet(ctx)
    var dgs = digestsGet(ctx)
    var nts = notesGet(ctx)
    var rns = quizLogGet(ctx)
    var add = 0, upd = 0, skip = 0

    inDocs.forEach(function (x) {
      var inc = normDoc(x)
      if (!inc) { skip++; return }
      var old = findDoc(docs, inc.id)
      if (old) {
        var merged = normDoc(mix(old, inc))
        if (!inc.text && old.text) merged.text = old.text
        if (!inc.tags.length) merged.tags = old.tags
        if (!inc.note) merged.note = old.note
        merged.textKept = !!merged.text
        docs = upsertDoc(docs, merged)
        upd++
      } else {
        docs = upsertDoc(docs, inc)
        add++
      }
    })

    inDgs.forEach(function (x) {
      var inc = normDigest(x)
      if (!inc || !inc.docId) { skip++; return }
      var clash = false
      dgs.forEach(function (e) {
        if (e.id !== inc.id && e.docId === inc.docId && e.version === inc.version) clash = true
      })
      if (clash) inc.version = nextVersion(dgs, inc.docId)
      var exists = false
      for (var i = 0; i < dgs.length; i++) if (dgs[i].id === inc.id) { exists = true; break }
      dgs = upsertById(dgs, inc)
      if (exists) upd++; else add++
    })

    inNts.forEach(function (x) {
      var inc = normNote(x)
      if (!inc || !inc.docId) { skip++; return }
      var exists = false
      for (var i = 0; i < nts.length; i++) if (nts[i].id === inc.id) { exists = true; break }
      nts = upsertById(nts, inc)
      if (exists) upd++; else add++
    })

    inRuns.forEach(function (x) {
      var inc = normRun(x)
      if (!inc || !inc.docId) { skip++; return }
      var exists = false
      for (var i = 0; i < rns.length; i++) if (rns[i].id === inc.id) { exists = true; break }
      rns = upsertById(rns, inc)
      if (exists) upd++; else add++
    })

    docsSave(ctx, docs)
    digestsSave(ctx, dgs)
    notesSave(ctx, nts)
    quizLogSave(ctx, rns)
    return {
      ok: true,
      msg: '合并完成：新增 ' + add + ' 条、覆盖 ' + upd + ' 条'
        + (skip ? '、跳过 ' + skip + ' 条无效数据' : '') + '。'
    }
  }

  /* ══════════════ 20. Shell：状态 / 渲染 / 事件委托 ══════════════ */

  function syncMeta(S, force) {
    var cur = S.cur
    if (!cur) { S.meta = { id: '', name: '', tags: '', note: '' }; return }
    if (force || !S.meta || S.meta.id !== cur.id) {
      S.meta = { id: cur.id, name: cur.name, tags: cur.tags.join(' '), note: cur.note }
    }
  }
  function syncSel(S) {
    var cur = S.cur
    var list = digestsOf(S.digests, cur ? cur.id : '')
    if (!list.length) {
      S.dgSel = ''
      S.quizDigestId = ''
      S.dgA = ''
      S.dgB = ''
      return
    }
    if (!findDigest(list, S.dgSel)) S.dgSel = list[0].id
    var qs = list.filter(hasQuiz)
    var curQ = findDigest(list, S.quizDigestId)
    if (!curQ || !hasQuiz(curQ)) S.quizDigestId = qs.length ? qs[0].id : ''
    if (!findDigest(list, S.dgA)) S.dgA = list.length > 1 ? list[1].id : list[0].id
    if (!findDigest(list, S.dgB)) S.dgB = list[0].id
    if (S.run && !findDigest(list, S.run.digestId)) S.run = null
  }

  function stateOf(ctx) {
    var cfg = cfgGet(ctx)
    var docs = docsGet(ctx)
    var digests = digestsGet(ctx)
    var notes = notesGet(ctx)
    var quizLog = quizLogGet(ctx)
    var lastId = keepGet(ctx, K_LAST_ID, '')
    var v = keepGet(ctx, K_LAST_VIEW, 'library')
    var cur = findDoc(docs, lastId) || (docs.length ? docs[0] : null)
    var S = {
      cfg: cfg,
      docs: docs,
      digests: digests,
      notes: notes,
      quizLog: quizLog,
      cur: cur,
      curId: cur ? cur.id : '',
      view: viewOf(v).k,
      stats: statsOf(docs, digests, notes, quizLog),
      meta: { id: '', name: '', tags: '', note: '' },

      q: '', filter: 'all', sort: 'updated',
      dgSel: '', dgA: '', dgB: '', cmp: null,
      noteQ: '', noteScope: 'cur', noteTag: '',
      notePage: 1, noteTagNew: '重点', noteText: '',
      quizDigestId: '', run: null,
      impJson: '', impMsg: '', impOk: false,
      pendingClear: false,
      dup: null, parsed: null,
      sessionText: {},
      busy: false, note: '', err: ''
    }
    syncMeta(S, true)
    syncSel(S)
    if (cur) S.notePage = 1
    return S
  }

  function refresh(ctx, S, forceMeta) {
    S.cfg = cfgGet(ctx)
    S.docs = docsGet(ctx)
    S.digests = digestsGet(ctx)
    S.notes = notesGet(ctx)
    S.quizLog = quizLogGet(ctx)
    S.stats = statsOf(S.docs, S.digests, S.notes, S.quizLog)
    S.cur = findDoc(S.docs, S.curId) || (S.docs.length ? S.docs[0] : null)
    S.curId = S.cur ? S.cur.id : ''
    if (S.cur) keepSet(ctx, K_LAST_ID, S.cur.id)
    syncMeta(S, !!forceMeta)
    syncSel(S)
    if (S.cur && S.notePage > Math.max(1, S.cur.pagesCount)) S.notePage = Math.max(1, S.cur.pagesCount)
    return S
  }

  function setView(ctx, S, v) {
    S.view = viewOf(v).k
    keepSet(ctx, K_LAST_VIEW, S.view)
  }

  function renderError(e) {
    return '<div class="' + NS + 'empty">这块渲染失败了：' + esc(errText(e)) + ' —— 切到别的页还能继续用。</div>'
  }

  function render(root, ctx, S) {
    if (!root) return
    var v = viewOf(S.view)
    var head = '', list = ''
    try { head = v.head(ctx, S) } catch (e) { head = renderError(e) }
    try { list = v.list(ctx, S) } catch (e) { list = renderError(e) }
    var header = '<div class="' + NS + 'tabs" role="tablist">'
      + VIEWS.map(function (x) {
        return '<button class="' + NS + 'tab' + (S.view === x.k ? ' on' : '') + '" data-act="tab" data-v="' + x.k
          + '" role="tab" aria-selected="' + (S.view === x.k ? 'true' : 'false') + '">' + esc(x.t) + '</button>'
      }).join('') + '</div>'
    var u = undoGet(ctx)
    var undoBar = u
      ? '<div class="' + NS + 'note info" style="margin:0"><div><b>刚' + esc(u.label) + ' '
        + (u.docs.length + u.digests.length + u.notes.length + u.quizLog.length) + ' 项</b>'
        + '<span style="margin-left:8px">' + btn('undo', null, '撤销', 'pri mini') + '</span></div></div>'
      : ''
    root.innerHTML = '<div class="' + NS + 'page">' + header + undoBar
      + '<div data-region="body">' + head
      + '<div data-region="list">' + list + '</div></div></div>'
    bindRoot(root, ctx, S)
  }

  /** 输入时不整页重绘：只换列表区。搜索框在 head 里，所以光标不会跳。 */
  function rerenderList(ctx, S, root) {
    var node = root && root.querySelector ? root.querySelector('[data-region="list"]') : null
    if (!node) { render(root, ctx, S); return }
    var v = viewOf(S.view)
    try { node.innerHTML = v.list(ctx, S) } catch (e) { node.innerHTML = renderError(e) }
  }

  /** 取实体 id：行内按钮把 id 放 data-id，通用动作放 data-v —— 两者都要认。
   * 踩过：只读 data-v，于是带 data-id 的按钮全部静默无效（点了没反应，控制台干净）。 */
  function idOf(el, value) {
    var id = el && el.getAttribute && el.getAttribute('data-id')
    return id || value || ''
  }

  function bindRoot(root, ctx, S) {
    if (!root || root.__pdBound) return
    root.__pdBound = true
    var onClick = function (ev) {
      var t = ev.target
      for (var i = 0; i < 6 && t && t !== root; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        doAct(ctx, S, root, a, t.getAttribute('data-v'), t)
        return
      }
    }
    var onInput = function (ev) { onFieldInput(ctx, S, root, ev.target) }
    var onChange = function (ev) {
      var el = ev.target
      if (!el || !el.getAttribute) return
      var a = el.getAttribute('data-act')
      if (!a) return
      if (a === 'lib-filter') { S.filter = el.value; render(root, ctx, S) }
      else if (a === 'lib-sort') { S.sort = el.value; render(root, ctx, S) }
      else if (a === 'note-scope') { S.noteScope = el.value === 'all' ? 'all' : 'cur'; rerenderList(ctx, S, root) }
      else if (a === 'note-tag') { S.noteTag = String(el.value || ''); rerenderList(ctx, S, root) }
      else if (a === 'note-newtag') { S.noteTagNew = normTag(el.value) }
      else if (a === 'note-page') { S.notePage = num(el.value, 1) }
      else if (a === 'cmp-a') { S.dgA = String(el.value || ''); S.cmp = null; rerenderList(ctx, S, root) }
      else if (a === 'cmp-b') { S.dgB = String(el.value || ''); S.cmp = null; rerenderList(ctx, S, root) }
      else if (a === 'quiz-digest') { S.quizDigestId = String(el.value || ''); rerenderList(ctx, S, root) }
      else if (a === 'cfg-pages') {
        var n = clamp(el.value, 1, 200, 12)
        cfgOfficialSet(ctx, 'pages', n)
        S.cfg.pages = n
        render(root, ctx, S)
      } else if (a === 'cfg-kind') {
        var k = String(el.value || '')
        if (KINDS.indexOf(k) < 0) return
        cfgOfficialSet(ctx, 'kind', k)
        S.cfg.kind = k
        render(root, ctx, S)
      }
    }
    root.__pdHandlers = { click: onClick, input: onInput, change: onChange }
    root.addEventListener('click', onClick)
    root.addEventListener('input', onInput)
    root.addEventListener('change', onChange)
  }

  /** 输入类：只改状态，必要时只重绘列表区（绝不整页重绘，否则焦点/光标会丢） */
  function onFieldInput(ctx, S, root, el) {
    if (!el || !el.getAttribute) return
    var a = el.getAttribute('data-act')
    if (!a) return
    if (a === 'lib-q') { S.q = el.value; rerenderList(ctx, S, root); return }
    if (a === 'note-q') { S.noteQ = el.value; rerenderList(ctx, S, root); return }
    if (a === 'meta-name' || a === 'meta-tags' || a === 'meta-note') {
      if (!S.meta) S.meta = { id: '', name: '', tags: '', note: '' }
      if (a === 'meta-name') S.meta.name = el.value
      else if (a === 'meta-tags') S.meta.tags = el.value
      else S.meta.note = el.value
      return
    }
    if (a === 'note-text') { S.noteText = el.value; return }
    if (a === 'note-page') { S.notePage = num(el.value, 1); return }
    if (a === 'imp-json') { S.impJson = el.value; S.impMsg = ''; return }
  }

  /* ══════════════ 21. 动作分发 ══════════════ */

  function parseTags(raw) {
    return String(raw || '').split(/[\s,，、;；]+/).map(function (t) { return flat(t) }).filter(Boolean).slice(0, MAX_TAGS)
  }

  function startRun(ctx, S, root) {
    var list = digestsOf(S.digests, S.cur ? S.cur.id : '')
    var dg = findDigest(list, S.quizDigestId)
    if (!dg || !dg.quiz.length) {
      var qs = list.filter(hasQuiz)
      dg = qs.length ? qs[0] : null
    }
    if (!dg) { toast(ctx, '这份文献还没有可出的题', 'warn'); return }
    S.quizDigestId = dg.id
    S.run = { digestId: dg.id, answers: {} }
    render(root, ctx, S)
  }

  function submitRun(ctx, S, root) {
    if (!S.run || !S.cur) return
    var dg = findDigest(S.digests, S.run.digestId)
    if (!dg) { S.run = null; render(root, ctx, S); return }
    var answers = []
    Object.keys(S.run.answers).forEach(function (k) {
      answers.push({ qi: num(k), correct: !!S.run.answers[k] })
    })
    answers.sort(function (a, b) { return a.qi - b.qi })
    if (!answers.length) { toast(ctx, '这一轮还没作答，先点几道', 'warn'); return }
    var saved = runAdd(ctx, {
      id: uid('qn'), docId: S.cur.id, digestId: dg.id, at: now(), answers: answers
    })
    S.run = null
    refresh(ctx, S)
    toast(ctx, saved ? ('本轮 ' + runRight(saved) + '/' + saved.answers.length + '，得分 ' + saved.score + '% 已记入历史') : '还没记上', saved ? 'success' : 'warn')
    render(root, ctx, S)
  }

  function doAct(ctx, S, root, act, v, el) {
    /* ── 通用 ── */
    if (act === 'tab') {
      /* 切页时重读一次实体：别的入口（面板动作、hook、导入）可能刚改过数据，
       * 只靠内存里的 S 会出现"切过去还是旧的"这种假死。读一次很便宜（几条数组）。 */
      setView(ctx, S, v)
      refresh(ctx, S)
      render(root, ctx, S)
      return
    }
    if (act === 'undo') {
      var u = undoGet(ctx)
      if (!u) { toast(ctx, '没有可撤销的操作', 'warn'); return }
      undoApply(ctx, u)
      refresh(ctx, S, true)
      toast(ctx, '已撤销「' + u.label + '」', 'success')
      render(root, ctx, S)
      return
    }

    /* ── 解析 / 入库 ── */
    if (act === 'pick') { pickPdf(ctx, S, root); return }
    if (act === 'dup-update') {
      var dupId = idOf(el, v)
      if (!S.dup) return
      var pdoc = S.dup.doc
      docPatch(ctx, dupId, {
        pagesCount: pdoc.pagesCount,
        chars: pdoc.chars,
        emptyPages: pdoc.emptyPages,
        clipped: pdoc.clipped,
        text: pdoc.text,
        pagesMeta: pdoc.pagesMeta
      })
      S.curId = dupId
      S.dup = null
      refresh(ctx, S, true)
      toast(ctx, '已更新文字层，已有的档案与批注都还在', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'dup-new') {
      if (!S.dup) return
      var nd = normDoc(S.dup.doc)
      docAdd(ctx, nd)
      S.curId = nd.id
      S.dup = null
      refresh(ctx, S, true)
      toast(ctx, '已另存为新文献', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'dup-cancel') {
      if (S.dup) S.sessionText[S.dup.doc.id] = ''
      S.dup = null
      toast(ctx, '已丢弃这次解析', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'parse-save') {
      if (!S.parsed) return
      var pd = normDoc(S.parsed.doc)
      docAdd(ctx, pd)
      S.curId = pd.id
      S.parsed = null
      refresh(ctx, S, true)
      toast(ctx, '已存入文献库', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'parse-drop') {
      S.parsed = null
      toast(ctx, '已丢弃这次解析', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 文献 ── */
    if (act === 'doc-open') {
      var oid = idOf(el, v)
      if (!findDoc(S.docs, oid)) return
      S.curId = oid
      keepSet(ctx, K_LAST_ID, oid)
      S.err = ''; S.cmp = null; S.run = null
      refresh(ctx, S, true)
      render(root, ctx, S)
      return
    }
    if (act === 'doc-archive') {
      var aid = idOf(el, v)
      var ad = findDoc(S.docs, aid)
      if (!ad) return
      docPatch(ctx, aid, { archived: !ad.archived })
      refresh(ctx, S)
      toast(ctx, ad.archived ? '已归档（可在「已归档」里找回）' : '已恢复', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'doc-del') {
      var did = idOf(el, v)
      var dd = findDoc(S.docs, did)
      if (!dd) return
      var depDg = digestsOf(S.digests, did)
      var depNt = notesOf(S.notes, did)
      var depRn = runsOf(S.quizLog, did)
      undoSet(ctx, { docs: [dd], digests: depDg, notes: depNt, quizLog: depRn }, '删除文献')
      docDel(ctx, did)
      digestsSave(ctx, S.digests.filter(function (x) { return x.docId !== did }))
      notesSave(ctx, S.notes.filter(function (x) { return x.docId !== did }))
      quizLogSave(ctx, S.quizLog.filter(function (x) { return x.docId !== did }))
      if (S.curId === did) {
        var left = docsGet(ctx)
        S.curId = left.length ? left[0].id : ''
      }
      S.run = null
      refresh(ctx, S, true)
      toast(ctx, '已删除《' + dd.name + '》及其 ' + depDg.length + ' 版档案 · 可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'doc-save') {
      var sid = idOf(el, v)
      var doc0 = findDoc(S.docs, sid)
      if (!doc0 || !S.meta) return
      var nm = flat(S.meta.name)
      if (!nm) { toast(ctx, '名称不能为空', 'warn'); return }
      docPatch(ctx, sid, { name: nm, tags: parseTags(S.meta.tags), note: String(S.meta.note || '') })
      refresh(ctx, S, true)
      toast(ctx, '元信息已保存', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'doc-reset') {
      refresh(ctx, S, true)
      toast(ctx, '已还原为保存前的值', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 提炼 ── */
    if (act === 'digest') { runDigest(ctx, S, root); return }
    if (act === 'ask') { askCoach(ctx, S); return }
    if (act === 'dg-view') {
      var gid = idOf(el, v)
      if (!findDigest(S.digests, gid)) return
      S.dgSel = gid
      S.cmp = null
      render(root, ctx, S)
      return
    }
    if (act === 'dg-del') {
      var gdel = idOf(el, v)
      var g0 = findDigest(S.digests, gdel)
      if (!g0) return
      undoSet(ctx, { digests: [g0] }, '删除 v' + g0.version + ' 档案')
      delDigest(ctx, gdel)
      if (S.dgSel === gdel) S.dgSel = ''
      S.cmp = null
      refresh(ctx, S)
      toast(ctx, '已删除 v' + g0.version + '，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'cmp-run') {
      if (S.dgA === S.dgB) { toast(ctx, '选了两个相同的版本，换一个再比', 'warn'); return }
      var a = findDigest(S.digests, S.dgA)
      var b = findDigest(S.digests, S.dgB)
      if (!a || !b) { toast(ctx, '这两版有一版已经不在了', 'warn'); return }
      S.cmp = { a: a.id, b: b.id, diff: diffDigests(a, b) }
      render(root, ctx, S)
      return
    }

    /* ── 批注 ── */
    if (act === 'note-add') {
      if (!S.cur) return
      var body = String(S.noteText || '')
      if (!flat(body)) { toast(ctx, '先写点什么再记下来', 'info'); return }
      var maxP = Math.max(1, S.cur.pagesCount || 1)
      noteAdd(ctx, S.cur.id, clamp(S.notePage, 1, maxP, 1), body, S.noteTagNew)
      S.noteText = ''
      refresh(ctx, S)
      toast(ctx, '已记下第 ' + clamp(S.notePage, 1, maxP, 1) + ' 页的批注', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'note-clear') { S.noteText = ''; render(root, ctx, S); return }
    if (act === 'note-del') {
      var nid = idOf(el, v)
      var n0 = null
      S.notes.forEach(function (x) { if (x.id === nid) n0 = x })
      if (!n0) return
      undoSet(ctx, { notes: [n0] }, '删除批注')
      noteDel(ctx, nid)
      refresh(ctx, S)
      toast(ctx, '已删除批注，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'note-export') {
      if (!S.notes.length) { toast(ctx, '还没有批注可导出', 'warn'); return }
      var nm2 = 'PDF批注_' + (S.noteScope === 'all' ? '全部' : fileNameSafe(S.cur ? S.cur.name : '文献')) + '_' + stamp() + '.md'
      if (download(ctx, nm2, notesMd(S, S.noteScope), 'text/markdown;charset=utf-8')) {
        toast(ctx, '已导出 ' + notesFiltered(S).length + ' 条批注', 'success')
      }
      return
    }

    /* ── 自测 ── */
    if (act === 'quiz-start') { startRun(ctx, S, root); return }
    if (act === 'quiz-set') {
      S.quizDigestId = idOf(el, v)
      setView(ctx, S, 'quiz')
      render(root, ctx, S)
      return
    }
    if (act === 'quiz-ans') {
      if (!S.run) return
      var pair = String(v || '').split(':')
      var qi = num(pair[0], -1)
      if (qi < 0) return
      S.run.answers[qi] = pair[1] === '1' ? 1 : 0
      /* 只重绘列表区：进度条和题卡都在里面，滚动位置不会被打回顶部 */
      rerenderList(ctx, S, root)
      return
    }
    if (act === 'quiz-submit') { submitRun(ctx, S, root); return }
    if (act === 'quiz-cancel') {
      S.run = null
      toast(ctx, '已放弃这一轮（没有记成绩）', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'quiz-del') {
      var rid = idOf(el, v)
      var r0 = null
      S.quizLog.forEach(function (x) { if (x.id === rid) r0 = x })
      if (!r0) return
      undoSet(ctx, { quizLog: [r0] }, '删除自测记录')
      runDel(ctx, rid)
      refresh(ctx, S)
      toast(ctx, '已删除这条自测记录，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'quiz-reset') {
      if (!S.cur) return
      var rr = runsOf(S.quizLog, S.cur.id)
      if (!rr.length) { toast(ctx, '本来就没有自测记录', 'warn'); return }
      undoSet(ctx, { quizLog: rr }, '清空自测记录')
      runsReset(ctx, S.cur.id)
      refresh(ctx, S)
      toast(ctx, '已清空 ' + rr.length + ' 轮记录，可撤销', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 导入导出 ── */
    if (act === 'export-json') {
      if (!payloadJson || !S.docs.length) { toast(ctx, '文献库是空的，没有可导出的数据', 'warn'); return }
      var f1 = 'PDF文献库_备份_' + stamp() + '.json'
      if (download(ctx, f1, payloadJson(S), 'application/json')) {
        toast(ctx, '已导出 ' + S.docs.length + ' 份文献 / ' + S.digests.length + ' 版档案', 'success')
      }
      return
    }
    if (act === 'export-lib') {
      if (!S.docs.length) { toast(ctx, '文献库是空的', 'warn'); return }
      var f2 = 'PDF文献库_报告_' + stamp() + '.md'
      if (download(ctx, f2, libMd(S), 'text/markdown;charset=utf-8')) toast(ctx, '报告已导出', 'success')
      return
    }
    if (act === 'export-doc') {
      var eid = idOf(el, v) || S.curId
      var ed = findDoc(S.docs, eid)
      if (!ed) { toast(ctx, '先选一份文献', 'warn'); return }
      var f3 = 'PDF精读_' + fileNameSafe(ed.name.replace(/\.pdf$/i, '')) + '_' + stamp() + '.md'
      if (download(ctx, f3, docMd(S, ed, { all: true, withText: false }), 'text/markdown;charset=utf-8')) {
        toast(ctx, '已导出《' + ed.name + '》的报告', 'success')
      }
      return
    }
    if (act === 'imp-run') {
      var res = importJSON(ctx, S.impJson)
      S.impOk = !!res.ok
      S.impMsg = res.msg
      if (res.ok) {
        S.impJson = ''
        refresh(ctx, S, true)
      }
      render(root, ctx, S)
      return
    }
    if (act === 'clear-all') { S.pendingClear = true; render(root, ctx, S); return }
    if (act === 'clear-cancel') { S.pendingClear = false; render(root, ctx, S); return }
    if (act === 'clear-confirm') {
      dataSet(ctx, K_DOCS, [])
      dataSet(ctx, K_DIGESTS, [])
      dataSet(ctx, K_NOTES, [])
      dataSet(ctx, K_QUIZLOG, [])
      undoClear(ctx)
      S.pendingClear = false
      S.curId = ''
      S.run = null
      S.cmp = null
      refresh(ctx, S, true)
      toast(ctx, '本机文献库已清空', 'info')
      render(root, ctx, S)
      return
    }

    /* ── 设置 ── */
    if (act === 'cfg-auto') { S.cfg = cfgBoolSet(ctx, 'autoSave', !S.cfg.autoSave); render(root, ctx, S); return }
    if (act === 'cfg-text') { S.cfg = cfgBoolSet(ctx, 'keepText', !S.cfg.keepText); render(root, ctx, S); return }
    if (act === 'cfg-panel') { S.cfg = cfgBoolSet(ctx, 'showPanel', !S.cfg.showPanel); render(root, ctx, S); return }
  }

  /* ══════════════ 22. mount ══════════════ */

  function mount(el, ctx) {
    style(ctx)
    migrate(ctx)
    var S = stateOf(ctx)
    render(el, ctx, S)
    var onKey = function (ev) {
      if (ev && ev.key === 'Escape') {
        if (S.run) { S.run = null; render(el, ctx, S); return }
        if (S.dup) { S.dup = null; render(el, ctx, S); return }
        if (S.cmp) { S.cmp = null; render(el, ctx, S); return }
      }
    }
    el.addEventListener('keydown', onKey)
    return function () {
      try { el.removeEventListener('keydown', onKey) } catch (e) { }
      var h = el.__pdHandlers
      if (h) {
        try {
          el.removeEventListener('click', h.click)
          el.removeEventListener('input', h.input)
          el.removeEventListener('change', h.change)
        } catch (e) { }
        el.__pdHandlers = null
      }
      el.__pdBound = false
      el.innerHTML = ''
    }
  }

  /* ══════════════ 23. 面板：最近一份文献的摘要 ══════════════ */

  function panel(ctx) {
    style(ctx)
    var cfg = cfgGet(ctx)
    if (!cfg.showPanel) return ''
    var docs = docsGet(ctx)
    var digests = digestsGet(ctx)
    var notes = notesGet(ctx)
    var quizLog = quizLogGet(ctx)
    var st = statsOf(docs, digests, notes, quizLog)
    var d = docs.length ? docs[0] : null
    var header = '<div class="' + NS + 'panel"><div class="' + NS + 'panel-hd">'
      + '<span>' + MARK_INLINE + ' 文献库</span>'
      + '<span class="muted-sm" style="font-size:11px">' + st.docs + '/' + MAX_DOCS + ' 份</span></div>'
    if (!d) {
      return header + '<div class="' + NS + 'empty">还没有文献。文件在本机解析，不上传。</div></div>'
    }
    var dg = latestDigest(digests, d.id)
    var ds = docStatsOf({ digests: digests, notes: notes, quizLog: quizLog }, d)
    var body = '<div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'
      + esc(d.name) + '</div>'
      + '<div class="muted-sm" style="font-size:11px;margin:2px 0 6px">' + d.pagesCount + ' 页 · ' + d.chars + ' 字 · '
      + esc(fmtTime(d.updatedAt)) + '</div>'
    if (dg && dg.points.length) {
      body += '<div style="font-size:11.5px;line-height:1.7">'
        + dg.points.slice(0, 2).map(function (p) { return '· ' + esc(trunc(p, 40)) }).join('<br>') + '</div>'
    } else {
      body += '<div class="muted-sm" style="font-size:11.5px">还没提炼；文字层已在本机。</div>'
    }
    body += '<div style="margin-top:6px;font-size:11px">档案 ' + ds.versions + ' 版 · 批注 ' + ds.notes + ' 条'
      + ' · 自测 ' + ds.runs + ' 轮'
      + (st.accuracy === null ? ' · 正确率暂无记录' : ' · 正确率 ' + st.accuracy + '%') + '</div>'
    var runs = runsOf(quizLog, d.id).slice(0, 10).reverse()
    if (runs.length) {
      body += '<div class="' + NS + 'bars">' + runs.map(function (r) {
        return '<i style="height:' + Math.max(2, Math.round(r.score / 100 * 26)) + 'px" title="'
          + esc(fmtTime(r.at) + ' · ' + r.score + '%') + '"></i>'
      }).join('') + '</div>'
    }
    return header + body + '</div>'
  }

  /* ══════════════ 24. api：tools / panels / config / queries / hooks / memory ══════════════ */

  var api = {
    id: PID,
    name: 'PDF 精读提炼',
    version: VERSION,
    author: '内置',
    desc: DESC,
    tools: [{
      id: 'pdf-digest',
      title: 'PDF 精读',
      icon: MARK_TILE,
      mount: function (el, ctx) { return mount(el, ctx) }
    }],
    init: function (ctx) { style(ctx) },
    shortcuts: [{
      key: 'alt+p', label: '打开 PDF 精读',
      run: function (ctx) { try { if (ctx && ctx.api && ctx.api.goTool) ctx.api.goTool('pdf-digest') } catch (e) { } }
    }],
    panels: [{
      id: 'pd-summary', title: 'PDF 精读摘要', icon: MARK_TILE, width: 300, height: 210,
      render: panel
    }],
    config: [
      /* ★ 原 config 契约：key / label / type / options / default / desc 全部保留 */
      { key: 'pages', label: '单次最多读几页', type: 'number', default: 12, desc: '大讲义先读前 N 页（默认 12；全书请分次读）' },
      { key: 'kind', label: '提炼侧重', type: 'select', options: ['考点为主', '公式为主', '例题为主'], default: '考点为主' },
      { key: 'autoSave', label: '解析后自动存入本机文献库', type: 'bool', default: true },
      { key: 'keepText', label: '留存文字层原文便于重新提炼', type: 'bool', default: true },
      { key: 'showPanel', label: '显示常驻摘要面板', type: 'bool', default: true },
    ],
    hooks: {
      /* 宿主若在别的入口触发提炼完成，可回调这个 hook 把文献标记为刚更新（不伪造档案） */
      pdfDigestDone: function (ctx, payload) {
        try {
          if (!payload || !payload.docId) return
          if (findDoc(docsGet(ctx), payload.docId)) docPatch(ctx, payload.docId, {})
        } catch (e) { }
      },
    },
    queries: [
      {
        key: 'pdf-read', label: '我读过哪些文献',
        run: function (ctx) {
          var docs = docsGet(ctx)
          if (!docs.length) return '本机还没有文献。PDF 在本机解析、不上传；选一份带文字层的 PDF 后才会留下记录。'
          var parts = docs.slice(0, 8).map(function (d, i) {
            var dgs = digestsOf(digestsGet(ctx), d.id)
            var nts = notesOf(notesGet(ctx), d.id)
            return (i + 1) + '）' + d.name + '（' + d.pagesCount + ' 页，' + d.chars + ' 字，'
              + dgs.length + ' 版档案，' + nts.length + ' 条批注' + (d.archived ? '，已归档' : '') + '）'
          })
          return '本机有 ' + docs.length + ' 份文献：' + parts.join('；') + '。'
            + (docs.length > 8 ? '另外还有 ' + (docs.length - 8) + ' 份。' : '')
        }
      },
      {
        key: 'pdf-points', label: '从讲义里提炼出哪些考点',
        run: function (ctx) {
          var docs = docsGet(ctx)
          var digests = digestsGet(ctx)
          var latest = []
          docs.forEach(function (d) {
            var dg = latestDigest(digests, d.id)
            if (dg) latest.push({ doc: d, dg: dg })
          })
          if (!latest.length) {
            return '还没有提炼档案。' + (docs.length
              ? '文献已在本机解析，配好 AI 后点「AI 提炼」即可；提炼失败会原样报错。'
              : '先选一份带文字层的 PDF。')
          }
          var st = statsOf(docs, digests, notesGet(ctx), quizLogGet(ctx))
          var pts = []
          latest.forEach(function (x) {
            x.dg.points.slice(0, 3).forEach(function (p) { pts.push(x.doc.name + '：' + p) })
          })
          return '按每份文献最新一版统计，已提炼 ' + latest.length + ' 份，共 '
            + st.points + ' 个考点、' + st.formulas + ' 条公式、' + st.traps + ' 个易错点。前几条：'
            + pts.slice(0, 8).join('；') + '。' + (pts.length > 8 ? '共 ' + pts.length + ' 条，完整清单见插件页「提炼档案」。' : '')
        }
      },
      {
        key: 'pdf-quiz', label: 'PDF 自测做得怎么样',
        run: function (ctx) {
          var docs = docsGet(ctx)
          var digests = digestsGet(ctx)
          var quizLog = quizLogGet(ctx)
          var st = statsOf(docs, digests, notesGet(ctx), quizLog)
          if (!st.questions) return '还没有生成自测题。先本机解析讲义，再点「AI 提炼」。'
          if (!st.runs) {
            return '已有 ' + st.questions + ' 道题，但还没有提交过一轮自测 —— 正确率不能靠猜。'
              + '做完点「我答对了 / 答错了」，提交后才会进历史。'
          }
          var best = null
          docs.forEach(function (d) {
            runsOf(quizLog, d.id).forEach(function (r) { if (best === null || r.score > best) best = r.score })
          })
          return '自测共 ' + st.questions + ' 道题，已提交 ' + st.runs + ' 轮（' + st.tries + ' 次作答），答对 '
            + st.rights + ' 次，正确率 ' + st.accuracy + '%，单轮最高 ' + best + '%。'
            + '（只统计点过按钮的作答，没答的题不算错。）'
        }
      },
    ],
    memory: '用户装有「PDF 精读提炼」（v3 起是文献库）：PDF 在本机解析（pdf.js + 独立 worker），不上传，只读文字层；'
      + '一份讲义可以存多版 AI 提炼档案（换侧重不覆盖旧版，可对比差异）、逐页批注（疑问/重点/例子/公式）、'
      + '多轮自测记录（每轮得分、正确率走势），支持 JSON 回环备份与 Markdown 精读报告，删除可撤销。'
      + '教练问「我读过哪些文献」（pdf-read）、「从讲义里提炼出哪些考点」（pdf-points）、'
      + '「PDF 自测做得怎么样」（pdf-quiz）时可查对应接口；'
      + '回答要带真实数字，扫描件无文字层要如实说读不到，不能编造讲义里没有的内容。',
  }

  if (typeof window !== 'undefined' && window.__PDFD_DEBUG__) {
    window.__pdfInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, stamp: stamp,
      fmtTime: fmtTime, hashStr: hashStr, docId: docId, uid: uid, hasKit: hasKit, tex: tex,
      cfgGet: cfgGet, cfgLocalSet: cfgLocalSet,
      normDoc: normDoc, docsGet: docsGet, docsSave: docsSave, findDoc: findDoc,
      upsertDoc: upsertDoc, docAdd: docAdd, docPatch: docPatch, docDel: docDel, dupDocs: dupDocs,
      normDigest: normDigest, digestsGet: digestsGet, digestsSave: digestsSave, digestsOf: digestsOf,
      latestDigest: latestDigest, nextVersion: nextVersion, addDigest: addDigest, delDigest: delDigest,
      findDigest: findDigest,
      normNote: normNote, notesGet: notesGet, notesSave: notesSave, notesOf: notesOf,
      noteAdd: noteAdd, noteDel: noteDel,
      normRun: normRun, quizLogGet: quizLogGet, quizLogSave: quizLogSave, runsOf: runsOf,
      runAdd: runAdd, runDel: runDel, runsReset: runsReset,
      diffDigests: diffDigests, statsOf: statsOf, docStatsOf: docStatsOf,
      docMd: docMd, libMd: libMd, notesMd: notesMd, payloadJson: payloadJson, importJSON: importJSON,
      undoGet: undoGet, undoSet: undoSet, undoApply: undoApply,
      stateOf: stateOf, refresh: refresh, render: render, mount: mount, panel: panel,
      VIEWS: VIEWS, api: api,
      MAX_DOCS: MAX_DOCS, MAX_FEED: MAX_FEED, MAX_DIGESTS_PER_DOC: MAX_DIGESTS_PER_DOC,
      MAX_NOTES_PER_DOC: MAX_NOTES_PER_DOC, MAX_RUNS: MAX_RUNS
    }
  }

  PluginBus.register(api)
})()
