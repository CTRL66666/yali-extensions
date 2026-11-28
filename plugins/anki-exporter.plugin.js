/* anki-exporter.plugin.js — 卡片工坊 · v3.0.0
 *
 * 【为什么从"导出器"变成"工坊"】
 * v1/v2 是**只读导出器**：读错题本 → 拼 CSV → 下载。它能用，但不是模块，
 * 是一次性动作 —— 导完什么都不剩；想改一个字的措辞只能回错题本改源数据。
 *
 * v3 把它做成**有自己业务实体的模块**：
 *   · 卡片是真实对象（id / 正反面 / 标签 / 牌组 / 状态 / 时间戳 / 来源），存 ctx.data，
 *     与错题本解耦 —— 改卡片不会改错题，删错题也不会删卡片。
 *   · 完整生命周期：导入候选 → 编辑 → 校验 → 分组 → 预览 → 导出 → 标已导出 → 增量再导出。
 *   · 完整 CRUD：新增/编辑/复制/删除/批量删除/批量改牌组/批量标可导出，删除可撤销。
 *   · 导入导出可回环：JSON 备份能粘回来继续用（Anki CSV 是单向的，JSON 是回环的）。
 *
 * 【兼容契约 · 一个字都不改】
 *   · 分号 CSV + BOM；正面=题面(+选项)/单词，背面=答案+解析(+trap)/词性+释义+例句；
 *   · 工具 id 'anki-exporter-page'、面板 'ak-today'、alt+a；
 *   · 查询 ak-count / ak-lint / ak-history / ak-format；config deckPrefix / includeOptions / includeTrap；
 *   · 导出文件名 `${deckPrefix}_${牌组|工坊}_${YYYYMMDD_HHmm}.csv`。
 *
 * 【数据纪律】
 *   卡片存本机（ctx.data('akCards')），**不进 Store 主集合、不参与云同步** ——
 *   它是"我为了做 Anki 卡整理的东西"，不是学习数据本身。上限 CARDS_MAX 条。
 */
;(function () {
  'use strict'

  var VERSION = '3.0.0'
  var PID = 'anki-exporter'
  var NS = 'ak-'
  var SCHEMA = 3

  var K_CARDS = 'akCards'         // 卡片实体
  var K_SCHEMA = 'akSchema'       // 数据结构版本（迁移用）
  var K_HISTORY = 'akHistory'     // 导出历史
  var K_CFG = 'akConfig'
  var K_LAST_VIEW = 'akView'
  var K_DRAFT = 'akDraft'         // 编辑器草稿（切视图不丢）
  var K_ADVICE = 'akAdvice'       // AI 选卡建议
  var K_UNDO = 'akUndo'           // 最近一次删除（可撤销）

  var CARDS_MAX = 3000
  var PAGE_DEF = 20
  var FRONT_MAX = 1200
  var BACK_MAX = 4000
  var TAGS_MAX = 8
  var MAX_EXPORT = 5000

  /* ══════════════ 1. 基础工具 ══════════════ */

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
  function nowTs() { return Date.now() }
  function NL() { return String.fromCharCode(10) }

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
    if (isNaN(d.getTime())) return '—'
    return dkey(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }
  function hashStr(s) {
    var h = 2166136261
    s = String(s)
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
    return (h >>> 0).toString(36)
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
  function toast(ctx, msg, level) {
    try { if (ctx && typeof ctx.notify === 'function') ctx.notify({ title: String(msg), level: level || 'info', timeout: 3200 }) }
    catch (e) { if (ctx && ctx.Toast && typeof ctx.Toast.show === 'function') ctx.Toast.show(String(msg), level) }
  }
  function confirmDo(ctx, msg) {
    try { if (ctx && ctx.api && typeof ctx.api.confirm === 'function') return !!ctx.api.confirm(msg) } catch (e) { }
    try { if (typeof window !== 'undefined' && window.confirm) return !!window.confirm(msg) } catch (e) { }
    return false
  }
  function keepGet(ctx, k, d) {
    try { if (ctx && ctx.keep && typeof ctx.keep.get === 'function') { var v = ctx.keep.get(k); return v == null ? d : v } } catch (e) { }
    return d
  }
  function keepSet(ctx, k, v) {
    try { if (ctx && ctx.keep && typeof ctx.keep.set === 'function') ctx.keep.set(k, v) } catch (e) { }
  }
  function dataGet(ctx, k, d) {
    try { if (ctx && typeof ctx.data === 'function') { var v = ctx.data(k); return v == null ? d : v } } catch (e) { }
    return d
  }
  function dataSet(ctx, k, v) {
    try { if (ctx && typeof ctx.data === 'function') ctx.data(k, v) } catch (e) { }
    return v
  }
  function aiReady(ctx) {
    try { return !!(ctx && ctx.ai && typeof ctx.ai.has === 'function' && ctx.ai.has()) } catch (e) { return false }
  }

  function cfgGet(ctx) {
    var d = { prefix: 'anki', includeOptions: true, includeTrap: true, pageSize: PAGE_DEF }
    var got = dataGet(ctx, K_CFG, null)
    if (got && typeof got === 'object') {
      d.prefix = flat(got.prefix) || 'anki'
      d.includeOptions = got.includeOptions !== false
      d.includeTrap = got.includeTrap !== false
      d.pageSize = clamp(got.pageSize, 5, 100, PAGE_DEF)
    }
    try { if (ctx && typeof ctx.config === 'function') d.prefix = flat(ctx.config('deckPrefix')) || d.prefix } catch (e) { }
    return d
  }
  function cfgSet(ctx, patch) {
    var d = cfgGet(ctx)
    Object.keys(patch || {}).forEach(function (k) { if (k in d) d[k] = patch[k] })
    return dataSet(ctx, K_CFG, d)
  }

  /* ══════════════ 2. 实体层：规范化 / 校验 / 读写 ══════════════ */

  /**
   * 卡片实体。
   * status: 'draft'（缺项）| 'ready'（可导出）| 'exported'（已导出过）
   * srcId/srcKind 记来源（错题 id / 单词），用于"这条导过没有"的判重。
   */
  function normCard(x) {
    if (!x || typeof x !== 'object') return null
    var front = String(x.front == null ? '' : x.front).slice(0, FRONT_MAX)
    var back = String(x.back == null ? '' : x.back).slice(0, BACK_MAX)
    var id = String(x.id || '').trim() || ('c' + nowTs().toString(36) + Math.floor(Math.random() * 1296).toString(36))
    var tags = Array.isArray(x.tags) ? x.tags.map(function (t) { return flat(t).slice(0, 24) })
      .filter(Boolean).slice(0, TAGS_MAX) : []
    var status = (x.status === 'exported' || x.status === 'ready' || x.status === 'draft') ? x.status : ''
    if (!status) status = (flat(front) && flat(back)) ? 'ready' : 'draft'
    return {
      id: id,
      front: front,
      back: back,
      tags: tags,
      deck: flat(x.deck).slice(0, 40) || '',
      status: status,
      createdAt: num(x.createdAt, nowTs()),
      updatedAt: num(x.updatedAt, nowTs()),
      exportedAt: num(x.exportedAt, 0),
      srcId: String(x.srcId || ''),
      srcKind: x.srcKind === 'vocab' ? 'vocab' : (x.srcKind === 'mistake' ? 'mistake' : '')
    }
  }

  function cardsGet(ctx) {
    var arr = dataGet(ctx, K_CARDS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < CARDS_MAX; i++) {
      var c = normCard(arr[i])
      if (c) out.push(c)
    }
    return out
  }
  function cardsSave(ctx, list) {
    var out = (list || []).slice(0, CARDS_MAX)
    dataSet(ctx, K_CARDS, out)
    return out
  }

  /** 单卡校验：errors 阻止导出，warns 只提示 */
  function lintCard(c) {
    var errors = [], warns = []
    if (!flat(c.front)) errors.push('正面为空 —— Anki 里会是一张问不出问题的卡')
    if (!flat(c.back)) errors.push('背面为空 —— 复习时翻不出内容')
    if (String(c.front).length > 800) warns.push('正面超过 800 字，手机上要滚好几屏')
    var lines = String(c.front).split(NL()).length
    if (lines > 12) warns.push('正面 ' + lines + ' 行，可能太长')
    if (flat(c.front) === flat(c.back)) warns.push('正反面完全一样')
    return { ok: errors.length === 0, errors: errors, warns: warns }
  }

  /** 整库体检：空卡 / 重复正面 / 超长 / 无牌组 */
  function lintAll(cards) {
    var empty = 0, noDeck = 0, longFront = 0, dup = 0
    var seen = {}
    cards.forEach(function (c) {
      if (!lintCard(c).ok) empty++
      if (!c.deck) noDeck++
      if (String(c.front).length > 800) longFront++
      var k = hashStr(flat(c.front).toLowerCase())
      if (seen[k]) dup++
      else seen[k] = 1
    })
    return { total: cards.length, empty: empty, dup: dup, noDeck: noDeck, longFront: longFront }
  }

  function mkCard(patch) {
    var t = nowTs()
    var base = Object.assign({
      id: 'c' + t.toString(36) + Math.floor(Math.random() * 1296).toString(36),
      createdAt: t, updatedAt: t
    }, patch || {})
    return normCard(base)
  }

  function upsertCard(list, card) {
    var out = [], hit = false
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === card.id) { out.push(card); hit = true }
      else out.push(list[i])
    }
    if (!hit) out.unshift(card)
    return out
  }
  function findCard(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]
    return null
  }

  /* ══════════════ 3. 来源层：错题/单词 → 候选卡 ══════════════ */

  function storeOf(ctx) {
    try { return (ctx && ctx.Store && typeof ctx.Store.get === 'function') ? (ctx.Store.get() || {}) : {} } catch (e) { return {} }
  }

  var SUBJECT_LABEL = { math: '数学', eng: '英语', pol: '政治', major: '专业课' }

  /**
   * 候选卡：从 Store 现算，不落库。判重靠 srcId ——
   * 同一条错题/同一个单词只应有一张卡；用户改了卡面文字不影响判重（srcId 不变），这是刻意的。
   */
  function candidates(ctx, kind, q) {
    var s = storeOf(ctx)
    var cfg = cfgGet(ctx)
    var query = flat(q).toLowerCase()
    var out = []
    if (kind === 'vocab') {
      var vocab = Array.isArray(s.vocab) ? s.vocab : []
      vocab.forEach(function (v) {
        if (!v) return
        var word = String(v.word || '')
        if (!word) return
        if (query && word.toLowerCase().indexOf(query) < 0) return
        var back = [v.pos, v.meaning, v.example].filter(function (x) { return x != null && String(x) !== '' }).join(NL())
        out.push(normCard({
          id: 'src-v-' + hashStr(word), front: word, back: back,
          tags: v.book ? [String(v.book).slice(0, 20)] : [],
          deck: '单词', srcId: 'vocab:' + word, srcKind: 'vocab',
          status: flat(back) ? 'ready' : 'draft'
        }))
      })
    } else {
      var mistakes = Array.isArray(s.mistakes) ? s.mistakes : []
      mistakes.forEach(function (m, i) {
        if (!m) return
        var stem = String(m.stem || m.desc || '')
        if (!stem) return
        if (query && (stem + ' ' + String(m.answer || '')).toLowerCase().indexOf(query) < 0) return
        var front = stem
        if (cfg.includeOptions && Array.isArray(m.options) && m.options.length) front += NL() + m.options.join(NL())
        var back = [m.answer, m.solution].filter(function (x) { return x != null && String(x).trim() !== '' }).join(NL() + '——' + NL())
        if (cfg.includeTrap && m.trap) back += (back ? NL() + '——' + NL() : '') + '易错点：' + m.trap
        out.push(normCard({
          id: 'src-m-' + hashStr((m.id || '') + '#' + i),
          front: front, back: back,
          tags: [SUBJECT_LABEL[m.subject] || '综合'],
          deck: SUBJECT_LABEL[m.subject] || '综合',
          srcId: 'mistake:' + String(m.id || i), srcKind: 'mistake',
          status: flat(back) ? 'ready' : 'draft'
        }))
      })
    }
    /* 标出"已经在工坊里了" —— 判重按 srcId */
    var mine = cardsGet(ctx)
    var have = {}
    mine.forEach(function (c) { if (c.srcId) have[c.srcId] = c.id })
    out.forEach(function (c) { c.importedAs = have[c.srcId] || '' })
    return out
  }

  /* ══════════════ 4. 历史与撤销 ══════════════ */

  function historyGet(ctx) {
    var arr = dataGet(ctx, K_HISTORY, null)
    if (!Array.isArray(arr)) return []
    return arr.filter(function (x) { return x && x.at })
      .map(function (x) {
        return {
          at: num(x.at), n: num(x.n), name: flat(x.name), bytes: num(x.bytes),
          deck: flat(x.deck), srcs: Array.isArray(x.srcs) ? x.srcs : []
        }
      })
      .sort(function (a, b) { return b.at - a.at })
      .slice(0, 60)
  }
  function historyAdd(ctx, rec) {
    var arr = historyGet(ctx)
    arr.unshift(rec)
    return dataSet(ctx, K_HISTORY, arr.slice(0, 60))
  }

  function undoGet(ctx) {
    var u = dataGet(ctx, K_UNDO, null)
    if (!u || !Array.isArray(u.cards) || !u.cards.length) return null
    return { at: num(u.at), cards: u.cards.map(normCard).filter(Boolean), label: flat(u.label) || '删除' }
  }
  function undoSet(ctx, cards, label) {
    if (!cards || !cards.length) return null
    return dataSet(ctx, K_UNDO, { at: nowTs(), cards: cards, label: label || '删除' })
  }
  function undoClear(ctx) { dataSet(ctx, K_UNDO, null) }

  /* ══════════════ 5. 样式 ══════════════ */

  var CSS = [
    '.' + NS + 'page{display:flex;flex-direction:column;gap:12px;max-width:1180px;margin:0 auto}',
    '.' + NS + 'tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:8px}',
    '.' + NS + 'tab{border:1px solid var(--line);background:transparent;color:var(--text-secondary);border-radius:9px;padding:6px 13px;font-size:12px;cursor:pointer;transition:.16s}',
    '.' + NS + 'tab.on{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'card{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--glass-bg)}',
    '.' + NS + 'card h4{margin:0 0 10px;font-size:13.5px;display:flex;align-items:center;gap:7px}',
    '.' + NS + 'bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}',
    '.' + NS + 'inp{border:1px solid var(--line);border-radius:8px;padding:7px 10px;background:var(--bg-muted,transparent);color:var(--text-primary);font-size:12px;font-family:inherit;box-sizing:border-box}',
    '.' + NS + 'inp:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'ta{width:100%;min-height:96px;resize:vertical;line-height:1.7}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn:disabled{opacity:.45;cursor:not-allowed}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.danger{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'btn.sm{padding:3px 9px;font-size:11px}',
    '.' + NS + 'kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}',
    '.' + NS + 'kpis div{border:1px solid var(--line);border-radius:11px;padding:10px 12px;background:var(--glass-bg)}',
    '.' + NS + 'kpis b{display:block;font-size:19px;line-height:1.3}',
    '.' + NS + 'kpis span{font-size:11px;color:var(--text-secondary)}',
    '.' + NS + 'list{display:flex;flex-direction:column;gap:7px}',
    '.' + NS + 'row{border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--glass-bg);display:flex;gap:9px;align-items:flex-start}',
    '.' + NS + 'row.sel{border-color:var(--accent-text);box-shadow:0 0 0 1px var(--accent-text) inset}',
    '.' + NS + 'row-main{flex:1;min-width:0}',
    '.' + NS + 'row-f{font-size:12.5px;line-height:1.6;font-weight:600;white-space:pre-wrap;word-break:break-word;max-height:54px;overflow:hidden}',
    '.' + NS + 'row-b{font-size:11.5px;line-height:1.6;color:var(--text-secondary);margin-top:3px;white-space:pre-wrap;word-break:break-word;max-height:42px;overflow:hidden}',
    '.' + NS + 'row-m{display:flex;gap:5px;align-items:center;margin-top:5px;flex-wrap:wrap}',
    '.' + NS + 'tag{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:10px;color:var(--text-secondary)}',
    '.' + NS + 'tag.ok{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
    '.' + NS + 'tag.warn{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'tag.acc{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'note{display:flex;gap:8px;padding:9px 11px;border-radius:10px;margin-bottom:8px;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.7}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue)}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.9;padding:16px 8px;text-align:center}',
    '.' + NS + 'prev{border:1px solid var(--line);border-radius:11px;overflow:hidden}',
    '.' + NS + 'prev-q{padding:14px 16px;background:var(--surface,#fff);font-size:13px;line-height:1.75;white-space:pre-wrap;word-break:break-word}',
    '.' + NS + 'prev-hr{border-top:2px dashed var(--line);text-align:center;font-size:10px;color:var(--text-secondary);padding:2px}',
    '.' + NS + 'prev-a{padding:14px 16px;background:var(--bg-muted,rgba(0,0,0,.02));font-size:12.5px;line-height:1.75;color:var(--text-secondary);white-space:pre-wrap;word-break:break-word}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'field{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px}',
    '.' + NS + 'field:last-child{border-bottom:0}',
    '.' + NS + 'pager{display:flex;gap:6px;align-items:center;justify-content:center;margin-top:10px;font-size:11.5px;color:var(--text-secondary)}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap}',
    '.' + NS + 'panel{display:flex;flex-direction:column;gap:6px;font-size:12px}',
    '.' + NS + 'ic{display:inline-flex;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}}'
  ].join(NL())

  function style(ctx) {
    try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { }
  }

  /* ══════════════ 6. 视图：卡片库 ══════════════ */

  function filtered(S) {
    var q = flat(S.q).toLowerCase()
    var list = S.cards.filter(function (c) {
      if (S.filter !== 'all' && c.status !== S.filter) return false
      if (S.deck && c.deck !== S.deck) return false
      if (!q) return true
      return (c.front + ' ' + c.back + ' ' + c.tags.join(' ')).toLowerCase().indexOf(q) >= 0
    })
    if (S.sort === 'created') list.sort(function (a, b) { return b.createdAt - a.createdAt })
    else if (S.sort === 'front') list.sort(function (a, b) { return flat(a.front).localeCompare(flat(b.front)) })
    else list.sort(function (a, b) { return b.updatedAt - a.updatedAt })
    return list
  }

  function viewLibrary(ctx, S) {
    var list = filtered(S)
    var size = S.cfg.pageSize
    var pages = Math.max(1, Math.ceil(list.length / size))
    var page = clamp(S.page, 0, pages - 1, 0)
    var slice = list.slice(page * size, page * size + size)
    var selN = Object.keys(S.selected).length
    var out = []

    out.push('<div class="' + NS + 'kpis">'
      + '<div><b>' + S.cards.length + '</b><span>工坊卡片</span></div>'
      + '<div><b>' + S.cards.filter(function (c) { return c.status === 'ready' }).length + '</b><span>可导出</span></div>'
      + '<div><b>' + S.cards.filter(function (c) { return c.status === 'exported' }).length + '</b><span>已导出过</span></div>'
      + '<div><b>' + S.lint.empty + '</b><span>缺项（需补）</span></div>'
      + '</div>')

    out.push('<section class="' + NS + 'card"><div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="q" placeholder="搜正面/背面/标签" value="' + esc(S.q) + '" style="flex:1;min-width:170px">'
      + '<select class="' + NS + 'inp" data-act="filter">'
      + [['all', '全部 ' + S.cards.length], ['ready', '可导出'], ['draft', '缺项'], ['exported', '已导出']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.filter === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '<select class="' + NS + 'inp" data-act="deck">'
      + '<option value="">全部牌组</option>'
      + S.decks.map(function (d) { return '<option value="' + esc(d) + '"' + (S.deck === d ? ' selected' : '') + '>' + esc(d) + '</option>' }).join('')
      + '</select>'
      + '<select class="' + NS + 'inp" data-act="sort">'
      + [['updated', '最近修改'], ['created', '最新创建'], ['front', '按正面']]
        .map(function (x) { return '<option value="' + x[0] + '"' + (S.sort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>' }).join('')
      + '</select>'
      + '<button class="' + NS + 'btn pri" data-act="new">' + I('cpPlus', '+') + ' 新建卡片</button>'
      + '</div>')

    if (selN > 0) {
      out.push('<div class="' + NS + 'note info" style="margin:0 0 10px"><div><b>已选 ' + selN + ' 张</b>'
        + '<span class="' + NS + 'acts" style="margin-top:6px">'
        + '<button class="' + NS + 'btn sm" data-act="batch-deck">改牌组</button>'
        + '<button class="' + NS + 'btn sm" data-act="batch-ready">标为可导出</button>'
        + '<button class="' + NS + 'btn sm danger" data-act="batch-del">删除选中</button>'
        + '<button class="' + NS + 'btn sm" data-act="sel-clear">取消选择</button>'
        + '</span></div></div>')
    }

    if (!S.cards.length) {
      out.push('<div class="' + NS + 'empty"><b>工坊还是空的。</b><br>'
        + '两种开始：① 去「导入」把错题本/单词本变成候选卡（可挑、可改、按来源自动去重）；'
        + '② 点右上「新建卡片」手写一张。<br>'
        + '卡片存在本机、与错题本解耦 —— 改卡片不会改错题，删错题也不会删卡片。</div>')
    } else if (!list.length) {
      out.push('<div class="' + NS + 'empty">当前筛选下没有卡片。换个关键词，或把筛选切到「全部」。</div>')
    } else {
      out.push('<div class="' + NS + 'list">')
      slice.forEach(function (c) {
        var l = lintCard(c)
        var on = !!S.selected[c.id]
        out.push('<div class="' + NS + 'row' + (on ? ' sel' : '') + '">'
          + '<input type="checkbox" data-act="sel" data-id="' + esc(c.id) + '"' + (on ? ' checked' : '')
          + ' style="margin-top:3px;cursor:pointer" aria-label="选择这张卡">'
          + '<div class="' + NS + 'row-main">'
          + '<div class="' + NS + 'row-f">' + esc(trunc(c.front, 120) || '（正面为空）') + '</div>'
          + '<div class="' + NS + 'row-b">' + esc(trunc(c.back, 110) || '（背面为空）') + '</div>'
          + '<div class="' + NS + 'row-m">'
          + (c.deck ? '<span class="' + NS + 'tag acc">' + esc(c.deck) + '</span>' : '<span class="' + NS + 'tag warn">未分组</span>')
          + c.tags.map(function (t) { return '<span class="' + NS + 'tag">' + esc(t) + '</span>' }).join('')
          + (!l.ok ? '<span class="' + NS + 'tag warn">缺项</span>' : '')
          + (c.status === 'exported' ? '<span class="' + NS + 'tag ok">已导出</span>' : '')
          + (l.warns.length ? '<span class="' + NS + 'tag warn" title="' + esc(l.warns.join('；')) + '">' + l.warns.length + ' 项提示</span>' : '')
          + '</div></div>'
          + '<div style="display:flex;flex-direction:column;gap:4px">'
          + '<button class="' + NS + 'btn sm" data-act="edit" data-id="' + esc(c.id) + '">编辑</button>'
          + '<button class="' + NS + 'btn sm" data-act="dup" data-id="' + esc(c.id) + '">复制</button>'
          + '<button class="' + NS + 'btn sm danger" data-act="del" data-id="' + esc(c.id) + '">删除</button>'
          + '</div></div>')
      })
      out.push('</div>')
      if (pages > 1) {
        out.push('<div class="' + NS + 'pager">'
          + '<button class="' + NS + 'btn sm" data-act="page" data-v="-1"' + (page === 0 ? ' disabled' : '') + '>上一页</button>'
          + '<span>' + (page + 1) + ' / ' + pages + '（共 ' + list.length + ' 张）</span>'
          + '<button class="' + NS + 'btn sm" data-act="page" data-v="1"' + (page >= pages - 1 ? ' disabled' : '') + '>下一页</button>'
          + '</div>')
      }
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 7. 视图：编辑器 ══════════════ */

  function viewEditor(ctx, S) {
    var d = S.editDraft || { front: '', back: '', tags: [], deck: '', id: '' }
    var isNew = !d.id
    var l = lintCard(normCard(d) || { front: '', back: '' })
    var out = []
    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<h4 style="margin:0">' + I('cpPencil', '编') + ' ' + (isNew ? '新建卡片' : '编辑卡片') + '</h4>'
      + (isNew ? '<span class="' + NS + 'tag">草稿自动保存</span>' : '<span class="' + NS + 'tag">' + esc(d.id) + '</span>')
      + '</div>')

    out.push('<div class="' + NS + 'bar" style="margin-top:10px">'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">牌组</label>'
      + '<input class="' + NS + 'inp" data-act="ed-deck" list="ak-decks" value="' + esc(d.deck || '') + '" placeholder="如 数学 / 单词" style="width:150px">'
      + '<datalist id="ak-decks">' + S.decks.map(function (x) { return '<option value="' + esc(x) + '">' }).join('') + '</datalist>'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">标签</label>'
      + '<input class="' + NS + 'inp" data-act="ed-tags" value="' + esc(d.tags.join(' ')) + '" placeholder="空格分隔，最多 ' + TAGS_MAX + ' 个" style="flex:1;min-width:150px">'
      + '</div>')

    out.push('<div style="margin-top:8px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;display:flex;justify-content:space-between">'
      + '<span>正面（问题）</span><span>' + String(d.front || '').length + ' / ' + FRONT_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="ed-front" placeholder="这张卡要问什么？一卡一问效果最好。">'
      + esc(d.front || '') + '</textarea></div>')

    out.push('<div style="margin-top:10px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;display:flex;justify-content:space-between">'
      + '<span>背面（答案）</span><span>' + String(d.back || '').length + ' / ' + BACK_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="ed-back" style="min-height:140px" placeholder="答案与关键步骤。写成能独立看懂的样子。">'
      + esc(d.back || '') + '</textarea></div>')

    if (l.errors.length) {
      out.push('<div class="' + NS + 'note warn" style="margin-top:10px"><div><b>还不能保存</b>'
        + l.errors.map(esc).join('<br>') + '</div></div>')
    }
    if (l.warns.length) {
      out.push('<div class="' + NS + 'note info" style="margin-top:10px"><div><b>可以保存，但建议看看</b>'
        + l.warns.map(esc).join('<br>') + '</div></div>')
    }

    out.push('<div class="' + NS + 'bar" style="margin-top:12px">'
      + '<button class="' + NS + 'btn pri" data-act="ed-save">' + (isNew ? '保存并再建一张' : '保存') + '</button>'
      + '<button class="' + NS + 'btn" data-act="ed-save-close">保存并返回</button>'
      + '<button class="' + NS + 'btn" data-act="ed-cancel">取消</button>'
      + (isNew ? '' : '<button class="' + NS + 'btn danger" data-act="ed-del">删除这张</button>')
      + '</div>')
    out.push('<p class="' + NS + 'empty" style="text-align:left;padding:8px 0 0;font-size:11px">'
      + '草稿自动保存：切到别的视图再回来，写了一半的内容还在。Esc 可直接放弃返回。</p>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 8. 视图：导入 ══════════════ */

  function viewImport(ctx, S) {
    var kind = S.impKind
    var list = S.cands || []
    var selN = Object.keys(S.impSel).length
    var fresh = list.filter(function (c) { return !c.importedAs })
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('cpDownload', '入') + ' 从错题本 / 单词本导入</h4>'
      + '<p class="' + NS + 'empty" style="text-align:left;padding:0 0 10px;font-size:12px">'
      + '这里只**生成候选卡**，不会自动写进工坊。勾选后再点「导入选中」，之后在卡片库里随便改。'
      + '同一条错题/同一个单词只会有一张卡（按来源判重，重复导入不会产生副本）。</p>')

    out.push('<div class="' + NS + 'bar">'
      + '<div style="display:flex;gap:6px">'
      + [['mistake', '错题本'], ['vocab', '单词本']].map(function (x) {
        return '<button class="' + NS + 'btn' + (kind === x[0] ? ' pri' : '') + '" data-act="imp-kind" data-v="' + x[0] + '">' + x[1] + '</button>'
      }).join('') + '</div>'
      + '<input class="' + NS + 'inp" data-act="imp-q" placeholder="筛选关键词" value="' + esc(S.impQ) + '" style="flex:1;min-width:150px">'
      + '<span class="' + NS + 'tag">候选 ' + list.length + ' · 未导入 ' + fresh.length + '</span>'
      + '<button class="' + NS + 'btn" data-act="imp-sel-fresh">选全部未导入</button>'
      + '<button class="' + NS + 'btn" data-act="imp-clearsel">清空选择</button>'
      + '<button class="' + NS + 'btn pri" data-act="imp-do"' + (selN ? '' : ' disabled') + '>导入选中 ' + selN + '</button>'
      + '</div>')

    if (!list.length) {
      out.push('<div class="' + NS + 'empty">' + (kind === 'vocab' ? '单词本里还没有词条。' : '错题本里还没有条目。')
        + '<br>先去对应页面记录一些，再回来导入。</div>')
    } else {
      out.push('<div class="' + NS + 'list" style="margin-top:6px">')
      list.slice(0, 80).forEach(function (c) {
        var on = !!S.impSel[c.srcId]
        var already = !!c.importedAs
        out.push('<div class="' + NS + 'row' + (on ? ' sel' : '') + '">'
          + '<input type="checkbox" data-act="imp-sel" data-id="' + esc(c.srcId) + '"' + (on ? ' checked' : '')
          + (already ? ' disabled' : '') + ' style="margin-top:3px">'
          + '<div class="' + NS + 'row-main">'
          + '<div class="' + NS + 'row-f">' + esc(trunc(c.front, 100)) + '</div>'
          + '<div class="' + NS + 'row-b">' + esc(trunc(c.back, 90) || '（无答案 —— 导入后需要补）') + '</div>'
          + '<div class="' + NS + 'row-m">'
          + (c.deck ? '<span class="' + NS + 'tag acc">' + esc(c.deck) + '</span>' : '')
          + (already ? '<span class="' + NS + 'tag ok">已在工坊</span>' : '<span class="' + NS + 'tag">未导入</span>')
          + (!flat(c.back) ? '<span class="' + NS + 'tag warn">无背面</span>' : '')
          + '</div></div></div>')
      })
      out.push('</div>')
      if (list.length > 80) out.push('<p class="' + NS + 'empty" style="font-size:11px">仅列前 80 条候选，用关键词缩小范围。</p>')
    }
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><h4>从备份恢复（JSON）</h4>'
      + '<p class="' + NS + 'empty" style="text-align:left;padding:0 0 8px;font-size:12px">'
      + '把「导出 → 导出 JSON 备份」得到的文件内容粘到下面。'
      + '这是唯一的回环通道 —— Anki 的 CSV 只能导出，不能带回来继续编辑。</p>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="imp-json" placeholder=\'{"schema":3,"cards":[...]}\'>'
      + esc(S.impJson || '') + '</textarea>'
      + '<div class="' + NS + 'bar" style="margin-top:8px">'
      + '<button class="' + NS + 'btn pri" data-act="imp-json-do">解析并合并</button>'
      + '<span class="' + NS + 'tag">按 id 合并：同 id 覆盖，新 id 追加</span>'
      + '</div>'
      + (S.impJsonMsg ? '<div class="' + NS + 'note ' + (S.impJsonOk ? 'good' : 'warn') + '"><div>' + esc(S.impJsonMsg) + '</div></div>' : '')
      + '</section>')
    return out.join('')
  }

  /* ══════════════ 9. 视图：预览 ══════════════ */

  function viewPreview(ctx, S) {
    var list = filtered(S)
    var show = S.previewAll ? list.slice(0, 30) : (S.cards.length ? S.cards.slice(0, 3) : [])
    var out = []
    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px">'
      + '<h4 style="margin:0">' + I('shareOut', '看') + ' 卡片长什么样</h4>'
      + '<span style="display:flex;gap:6px">'
      + '<button class="' + NS + 'btn sm' + (S.previewAll ? '' : ' pri') + '" data-act="preview-mode" data-v="0">前 3 张</button>'
      + '<button class="' + NS + 'btn sm' + (S.previewAll ? ' pri' : '') + '" data-act="preview-mode" data-v="1">当前筛选 ' + list.length + ' 张</button>'
      + '</span></div>')
    if (!show.length) {
      out.push('<div class="' + NS + 'empty">没有可预览的卡片。</div>')
    } else {
      show.forEach(function (c) {
        out.push('<div style="margin-bottom:14px">'
          + '<div class="' + NS + 'prev">'
          + '<div class="' + NS + 'prev-q">' + esc(c.front || '（正面为空）') + '</div>'
          + '<div class="' + NS + 'prev-hr">— 翻面 —</div>'
          + '<div class="' + NS + 'prev-a">' + esc(c.back || '（背面为空）') + '</div>'
          + '</div>'
          + '<div class="' + NS + 'row-m" style="margin-top:5px">'
          + '<span class="' + NS + 'tag">' + esc(c.deck || '未分组') + '</span>'
          + c.tags.map(function (t) { return '<span class="' + NS + 'tag">' + esc(t) + '</span>' }).join('')
          + '</div></div>')
      })
      if (show.length >= 30) out.push('<p class="' + NS + 'empty" style="font-size:11px">预览最多 30 张，导出是全部。</p>')
    }
    out.push('<p class="' + NS + 'empty" style="font-size:11px;text-align:left">'
      + '这里模拟 Anki 的卡片结构（正面 / 翻面 / 背面）。'
      + 'LaTeX 在 Anki 里需要装 MathJax 才渲染，本插件保留原文不转图片。</p>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 10. 视图：导出 ══════════════ */

  function csvCell(s) { return '"' + String(s == null ? '' : s).split('"').join('""') + '"' }
  function toCSV(rows) { return rows.map(function (p) { return csvCell(p[0]) + ';' + csvCell(p[1]) }).join(NL()) }

  function exportable(S, deck) {
    return S.cards.filter(function (c) {
      if (lintCard(c).errors.length) return false
      if (deck && c.deck !== deck) return false
      if (S.exportScope === 'new' && c.status === 'exported') return false
      return true
    })
  }

  function viewExport(ctx, S) {
    var scopeList = exportable(S, S.expDeck)
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('shareOut', '出') + ' 导出到 Anki</h4>')
    out.push('<div class="' + NS + 'bar">'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">牌组</label>'
      + '<select class="' + NS + 'inp" data-act="exp-deck">'
      + '<option value="">全部牌组</option>'
      + S.decks.map(function (d) { return '<option value="' + esc(d) + '"' + (S.expDeck === d ? ' selected' : '') + '>' + esc(d) + '</option>' }).join('')
      + '</select>'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">范围</label>'
      + '<select class="' + NS + 'inp" data-act="exp-scope">'
      + '<option value="all"' + (S.exportScope === 'all' ? ' selected' : '') + '>全部可导出</option>'
      + '<option value="new"' + (S.exportScope === 'new' ? ' selected' : '') + '>只导没导过的</option>'
      + '</select>'
      + '<span class="' + NS + 'tag' + (scopeList.length ? ' acc' : ' warn') + '">将导出 ' + Math.min(scopeList.length, MAX_EXPORT) + ' 张</span>'
      + '</div>')

    if (!scopeList.length) {
      out.push('<div class="' + NS + 'empty">没有可导出的卡片。'
        + (S.cards.length ? '可能都标了「已导出」—— 把范围切到「全部可导出」；或先补齐缺项卡片。' : '工坊还是空的，先去「导入」或「新建」。')
        + '</div>')
    } else {
      out.push('<div class="' + NS + 'acts" style="margin-bottom:10px">'
        + '<button class="' + NS + 'btn pri" data-act="do-export">导出 CSV（Anki 导入）</button>'
        + '<button class="' + NS + 'btn" data-act="export-json">导出 JSON 备份</button>'
        + '</div>')
      out.push('<table class="' + NS + 'table"><thead><tr><th>正面</th><th>背面</th><th>牌组</th></tr></thead><tbody>')
      scopeList.slice(0, 8).forEach(function (c) {
        out.push('<tr><td>' + esc(trunc(c.front, 60)) + '</td><td>' + esc(trunc(c.back, 60)) + '</td><td>'
          + esc(c.deck || '—') + '</td></tr>')
      })
      out.push('</tbody></table>')
      if (scopeList.length > 8) out.push('<p class="' + NS + 'empty" style="font-size:11px">仅列前 8 张，导出是全部 ' + scopeList.length + ' 张。</p>')
    }
    out.push('<p class="' + NS + 'empty" style="text-align:left;font-size:11.5px">'
      + 'Anki 导入步骤：文件 → 导入 → 选 .csv → 字段分隔符选<b>分号</b> → 勾<b>允许 HTML</b> → 确认正/背面映射。<br>'
      + '导出后这些卡标成「已导出」但<b>不会删除</b> —— 想只导增量就把范围设成「只导没导过的」。</p>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 11. 视图：历史 ══════════════ */

  function viewHistory(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><h4>导出记录（只记文件名/张数，不复制卡片内容）</h4>'
      + (S.hist.length ? '<table class="' + NS + 'table"><thead><tr><th>时间</th><th>张数</th><th>牌组</th><th>文件</th></tr></thead><tbody>'
        + S.hist.map(function (x) {
          return '<tr><td>' + esc(timeText(x.at)) + '</td><td>' + x.n + '</td><td>' + esc(x.deck || '全部')
            + '</td><td>' + esc(trunc(x.name, 30)) + '</td></tr>'
        }).join('') + '</tbody></table>'
        : '<div class="' + NS + 'empty">还没有导出过。</div>')
      + '</section>')
    return out.join('')
  }

  /* ══════════════ 12. 视图：AI 选卡 ══════════════ */

  function viewAdvice(ctx, S) {
    var r = dataGet(ctx, K_ADVICE, null)
    var key = S.cards.length + '|' + (S.cards.length ? S.cards[0].id : '')
    var stale = r && r.key !== key
    var out = []
    out.push('<section class="' + NS + 'card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<h4 style="margin:0">' + I('cpBrain', 'AI') + ' 该先做哪些卡</h4>'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="ai-advice">' + (S.advBusy ? '分析中…' : (r ? '重新挑' : '让 AI 挑')) + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">需先配置 AI</button>')
      + '</div>')
    if (!aiReady(ctx)) {
      out.push('<div class="' + NS + 'note info"><div><b>这个视图需要 AI</b>'
        + '卡片库/编辑器/导入/预览/导出/历史全部本地可用。这里解决"几百张里先做哪几十张"。</div></div>')
    }
    if (S.advErr) out.push('<div class="' + NS + 'note warn"><div><b>没能分析</b>' + esc(S.advErr) + '</div></div>')
    if (r) {
      if (stale) out.push('<div class="' + NS + 'note info"><div><b>基于旧卡片</b>卡片有变动，建议重新挑。</div></div>')
      out.push('<div class="' + NS + 'note good"><div><b>' + esc(r.why || '') + '</b>' + esc(r.skip || '') + '</div></div>')
      if (r.tip) out.push('<div class="' + NS + 'note info"><div><b>建议</b>' + esc(r.tip) + '</div></div>')
      if (Array.isArray(r.pick) && r.pick.length) {
        out.push('<h4 style="margin:12px 0 6px;font-size:12.5px">挑中的卡片</h4>')
        r.pick.forEach(function (i) {
          var c = S.cards[i]
          if (!c) return
          out.push('<div class="' + NS + 'row"><div class="' + NS + 'row-main">'
            + '<div class="' + NS + 'row-f">' + esc(trunc(c.front, 90)) + '</div></div>'
            + '<button class="' + NS + 'btn sm" data-act="edit" data-id="' + esc(c.id) + '">编辑</button></div>')
        })
      }
      out.push('<p class="' + NS + 'empty" style="font-size:11px;text-align:left">生成于 ' + esc(timeText(r.at))
        + ' · 只发正面摘要与"有没有背面"，不发答案全文</p>')
    } else if (aiReady(ctx) && !S.advBusy) {
      out.push('<div class="' + NS + 'empty">还没有建议。点右上角，AI 读卡片正面摘要，挑出最值得先做的一批。</div>')
    }
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 13. 视图：设置 ══════════════ */

  function viewConfig(ctx, S) {
    var c = S.cfg
    var out = []
    out.push('<section class="' + NS + 'card"><h4>导出设置</h4>'
      + '<div class="' + NS + 'field"><label>文件名前缀</label><input class="' + NS + 'inp" data-act="cfg-prefix" value="' + esc(c.prefix) + '" style="width:130px"></div>'
      + '<div class="' + NS + 'field"><label>每页卡片数</label><input class="' + NS + 'inp" type="number" min="5" max="100" data-act="cfg-page" value="' + c.pageSize + '" style="width:80px"></div>'
      + '<div class="' + NS + 'field"><label>正面带选项（导入时）</label>'
      + '<button class="' + NS + 'btn' + (c.includeOptions ? ' pri' : '') + '" data-act="cfg-opt">' + (c.includeOptions ? '是' : '否') + '</button></div>'
      + '<div class="' + NS + 'field"><label>背面带易错点</label>'
      + '<button class="' + NS + 'btn' + (c.includeTrap ? ' pri' : '') + '" data-act="cfg-trap">' + (c.includeTrap ? '是' : '否') + '</button></div>'
      + '</section>')
    out.push('<section class="' + NS + 'card"><h4>数据</h4>'
      + '<div class="' + NS + 'field"><label>工坊卡片</label><span class="' + NS + 'tag">' + S.cards.length + ' / ' + CARDS_MAX + '</span></div>'
      + '<div class="' + NS + 'field"><label>导出记录</label><span class="' + NS + 'tag">' + S.hist.length + ' 条</span></div>'
      + '<p class="' + NS + 'empty" style="text-align:left;padding:8px 0 0;font-size:11.5px">'
      + '卡片存在本机插件数据里（ctx.data），<b>不进 Store 主集合、不参与云同步</b>。'
      + '换设备不会自动带过去 —— 要迁移就用「导出 JSON 备份」再在新设备「导入」。</p>'
      + '<div class="' + NS + 'acts" style="margin-top:10px">'
      + '<button class="' + NS + 'btn" data-act="export-json">导出 JSON 备份</button>'
      + '<button class="' + NS + 'btn danger" data-act="clear-all">清空工坊</button>'
      + '</div></section>')
    return out.join('')
  }

  var VIEWS = [
    { k: 'library', t: '卡片库', f: viewLibrary },
    { k: 'import', t: '导入', f: viewImport },
    { k: 'editor', t: '编辑', f: viewEditor },
    { k: 'preview', t: '预览', f: viewPreview },
    { k: 'export', t: '导出', f: viewExport },
    { k: 'advice', t: 'AI 选卡', f: viewAdvice },
    { k: 'history', t: '历史', f: viewHistory },
    { k: 'config', t: '设置', f: viewConfig }
  ]

  /* ══════════════ 14. Shell ══════════════ */

  function decksOf(cards) {
    var seen = {}, out = []
    cards.forEach(function (c) { if (c.deck && !seen[c.deck]) { seen[c.deck] = 1; out.push(c.deck) } })
    out.sort()
    return out
  }

  function migrate(ctx) {
    var v = num(dataGet(ctx, K_SCHEMA, 0))
    if (v === SCHEMA) return
    /* v2 → v3：v2 没有卡片实体，只有导出历史。这里只写 schema 号。
     * 留这一步是为了将来"数据形状变了"时有判据可依，而不是靠猜。 */
    cardsSave(ctx, cardsGet(ctx))
    dataSet(ctx, K_SCHEMA, SCHEMA)
  }

  function stateOf(ctx) {
    var cards = cardsGet(ctx)
    var v = keepGet(ctx, K_LAST_VIEW, 'library')
    var S = {
      cards: cards,
      decks: decksOf(cards),
      lint: lintAll(cards),
      hist: historyGet(ctx),
      cfg: cfgGet(ctx),
      q: '', filter: 'all', deck: '', sort: 'updated', page: 0,
      selected: {},
      editDraft: dataGet(ctx, K_DRAFT, null) || { front: '', back: '', tags: [], deck: '', id: '' },
      impKind: 'mistake', impQ: '', impSel: {}, cands: [],
      impJson: '', impJsonMsg: '', impJsonOk: false,
      expDeck: '', exportScope: 'new', previewAll: false,
      advBusy: false, advErr: '',
      view: VIEWS.some(function (x) { return x.k === v }) ? v : 'library'
    }
    S.cands = candidates(ctx, S.impKind, S.impQ)
    return S
  }

  function refresh(ctx, S) {
    S.cards = cardsGet(ctx)
    S.decks = decksOf(S.cards)
    S.lint = lintAll(S.cards)
    S.hist = historyGet(ctx)
    S.cfg = cfgGet(ctx)
    /* 选择集随删除自动收敛，避免"选了 10 张、删了 3 张还显示选了 10" */
    var alive = {}
    S.cards.forEach(function (c) { alive[c.id] = 1 })
    Object.keys(S.selected).forEach(function (id) { if (!alive[id]) delete S.selected[id] })
    return S
  }

  function saveDraft(ctx, d) { dataSet(ctx, K_DRAFT, d) }

  function goto(root, ctx, S, view) {
    if (!VIEWS.some(function (x) { return x.k === view })) return
    S.view = view
    keepSet(ctx, K_LAST_VIEW, view)
    if (view === 'import') S.cands = candidates(ctx, S.impKind, S.impQ)
    render(root, ctx, S)
  }

  function doCSV(ctx, S) {
    var list = exportable(S, S.expDeck)
    if (!list.length) { toast(ctx, '没有可导出的卡片', 'warn'); return }
    var use = list.slice(0, MAX_EXPORT)
    var rows = use.map(function (c) { return [c.front, c.back] })
    var text = '\ufeff' + toCSV(rows)
    var deckName = S.expDeck || ''
    var kindName = deckName || '工坊'
    var name = S.cfg.prefix + '_' + kindName + '_' + stamp() + '.csv'
    try {
      ctx.api.download(name, text, 'text/csv;charset=utf-8')
    } catch (e) {
      toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger'); return
    }
    var ids = {}
    use.forEach(function (c) { ids[c.id] = 1 })
    cardsSave(ctx, S.cards.map(function (c) {
      if (!ids[c.id]) return c
      return normCard(Object.assign({}, c, { status: 'exported', exportedAt: nowTs(), updatedAt: nowTs() }))
    }))
    historyAdd(ctx, { at: nowTs(), n: use.length, name: name, bytes: text.length * 2, deck: deckName, srcs: [] })
    refresh(ctx, S)
    toast(ctx, '已导出 ' + use.length + ' 张：' + name, 'success')
  }

  function doJSON(ctx, S) {
    var payload = { schema: SCHEMA, exportedAt: new Date().toISOString(), count: S.cards.length, cards: S.cards }
    var name = S.cfg.prefix + '_备份_' + stamp() + '.json'
    try {
      ctx.api.download(name, JSON.stringify(payload, null, 2), 'application/json')
      toast(ctx, '已导出 ' + S.cards.length + ' 张卡片的备份', 'success')
    } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
  }

  function importJSON(ctx, S, raw) {
    var txt = String(raw || '').trim()
    if (!txt) { S.impJsonMsg = '还是空的 —— 把 JSON 内容粘进来。'; S.impJsonOk = false; return }
    var obj = null
    try { obj = JSON.parse(txt) } catch (e) {
      S.impJsonMsg = 'JSON 解析失败：' + String((e && e.message) || e).slice(0, 80)
      S.impJsonOk = false; return
    }
    var arr = Array.isArray(obj) ? obj : (obj && Array.isArray(obj.cards) ? obj.cards : null)
    if (!arr) { S.impJsonMsg = '结构不对：应是 {schema, cards:[...]} 或卡片数组。'; S.impJsonOk = false; return }
    var merged = S.cards.slice()
    var added = 0, updated = 0, skipped = 0
    arr.forEach(function (x) {
      var c = normCard(x)
      if (!c) { skipped++; return }
      var idx = -1
      for (var i = 0; i < merged.length; i++) if (merged[i].id === c.id) { idx = i; break }
      if (idx >= 0) { merged[idx] = c; updated++ }
      else { merged.unshift(c); added++ }
    })
    cardsSave(ctx, merged.slice(0, CARDS_MAX))
    refresh(ctx, S)
    S.impJsonMsg = '合并完成：新增 ' + added + ' 张、覆盖 ' + updated + ' 张'
      + (skipped ? '、跳过 ' + skipped + ' 条无效数据' : '') + '。'
    S.impJsonOk = true
    S.impJson = ''
  }

  function askAdvice(ctx, root, S) {
    if (!aiReady(ctx)) { S.advErr = '还没配置 AI：去「设置 → AI 接口」填好后重试。'; render(root, ctx, S); return }
    if (!S.cards.length) { S.advErr = '工坊还是空的，先导入或新建几张。'; render(root, ctx, S); return }
    if (S.advBusy) return
    S.advBusy = true; S.advErr = ''
    render(root, ctx, S)
    var brief = S.cards.slice(0, 60).map(function (c, i) {
      return i + '|' + trunc(c.front, 60) + '|背面' + (flat(c.back) ? 'Y' : 'N')
    }).join(NL())
    var sys = '你是间隔复习教练。用户给你一份待做卡片的摘要（序号|正面摘要|是否有背面）。'
      + '判断**哪些最值得先做成卡**。只输出 JSON，不要 markdown：'
      + '{"pick":[序号数组，最多20，按值得程度降序],"why":"为什么挑这些（2-3句，说清标准）",'
      + '"skip":"建议跳过的类型（1-2句）","tip":"一条针对这个用户的导入建议（≤40字）"}'
      + '标准：背面为空的先跳过（做不成卡）；正面能独立作答的优先；概念稀疏的往后排。'
      + '**不许编造列表里没有的序号**。'
    var usr = '共 ' + S.cards.length + ' 张卡片（列出前 ' + Math.min(60, S.cards.length) + ' 张）：' + NL() + brief
    try {
      ctx.ai.json(sys, usr, { ctx: 'plugin.ai' }).then(function (r) {
        S.advBusy = false
        var o = (r && typeof r === 'object') ? r : {}
        var pick = Array.isArray(o.pick)
          ? o.pick.map(function (x) { return Math.floor(num(x, -1)) }).filter(function (n) { return n >= 0 && n < S.cards.length })
          : []
        if (!pick.length && !o.why) {
          S.advErr = 'AI 这次没给出可用建议（结构不完整）。可以再点一次。'
          render(root, ctx, S); return
        }
        dataSet(ctx, K_ADVICE, {
          at: nowTs(), key: S.cards.length + '|' + S.cards[0].id, pick: pick.slice(0, 20),
          why: String(o.why || ''), skip: String(o.skip || ''), tip: String(o.tip || '')
        })
        render(root, ctx, S)
      }).catch(function (e) {
        S.advBusy = false
        S.advErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 80)
        render(root, ctx, S)
      })
    } catch (e) {
      S.advBusy = false
      S.advErr = 'AI 调用异常：' + String((e && e.message) || e).slice(0, 80)
      render(root, ctx, S)
    }
  }

  /* ══════════════ 15. 事件 ══════════════ */

  /** 取目标卡片 id：行内按钮把 id 放 data-id，通用动作放 data-v —— 两者都要认。
   * 踩过：只读 data-v，于是「删除/编辑/复制」全部静默无效（点了没反应，控制台干净）。 */
  function idOf(el, value) {
    var id = el && el.getAttribute && el.getAttribute('data-id')
    return id || value || ''
  }

  function doAct(ctx, S, root, act, value, el) {
    if (act === 'tab') { goto(root, ctx, S, value); return }

    /* ── 卡片库 ── */
    if (act === 'new') {
      S.editDraft = { front: '', back: '', tags: [], deck: S.deck || '', id: '' }
      saveDraft(ctx, S.editDraft)
      goto(root, ctx, S, 'editor')
      return
    }
    if (act === 'edit') {
      var c = findCard(S.cards, idOf(el, value))
      if (!c) return
      S.editDraft = { id: c.id, front: c.front, back: c.back, tags: c.tags.slice(), deck: c.deck }
      saveDraft(ctx, S.editDraft)
      goto(root, ctx, S, 'editor')
      return
    }
    if (act === 'dup') {
      var src = findCard(S.cards, idOf(el, value))
      if (!src) return
      cardsSave(ctx, upsertCard(S.cards, mkCard({ front: src.front, back: src.back, tags: src.tags.slice(), deck: src.deck })))
      refresh(ctx, S)
      toast(ctx, '已复制一张', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'del') {
      var delId = idOf(el, value)
      var del = findCard(S.cards, delId)
      if (!del) return
      if (!confirmDo(ctx, '删除这张卡片？' + NL() + NL() + trunc(del.front, 60) + NL() + NL() + '删完可以在本页撤销。')) return
      undoSet(ctx, [del], '删除卡片')
      cardsSave(ctx, S.cards.filter(function (x) { return x.id !== delId }))
      refresh(ctx, S)
      toast(ctx, '已删除，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'sel') {
      var sid = el && el.getAttribute('data-id')
      if (!sid) return
      if (S.selected[sid]) delete S.selected[sid]
      else S.selected[sid] = 1
      render(root, ctx, S)
      return
    }
    if (act === 'sel-clear') { S.selected = {}; render(root, ctx, S); return }
    if (act === 'batch-del') {
      var ids = Object.keys(S.selected)
      if (!ids.length) return
      if (!confirmDo(ctx, '删除选中的 ' + ids.length + ' 张卡片？' + NL() + NL() + '删完可以在本页撤销（只保留最近一次）。')) return
      var gone = S.cards.filter(function (x) { return S.selected[x.id] })
      undoSet(ctx, gone, '批量删除')
      cardsSave(ctx, S.cards.filter(function (x) { return !S.selected[x.id] }))
      S.selected = {}
      refresh(ctx, S)
      toast(ctx, '已删除 ' + gone.length + ' 张，可撤销', 'info')
      render(root, ctx, S)
      return
    }
    if (act === 'batch-ready') {
      var ids2 = Object.keys(S.selected)
      if (!ids2.length) return
      var changed = 0
      cardsSave(ctx, S.cards.map(function (x) {
        if (!S.selected[x.id]) return x
        if (lintCard(x).errors.length) return x
        changed++
        return normCard(Object.assign({}, x, { status: 'ready', updatedAt: nowTs() }))
      }))
      refresh(ctx, S)
      toast(ctx, changed + ' 张标为可导出' + (changed < ids2.length ? '（' + (ids2.length - changed) + ' 张有缺项，已跳过）' : ''), changed ? 'success' : 'warn')
      render(root, ctx, S)
      return
    }
    if (act === 'batch-deck') {
      var ids3 = Object.keys(S.selected)
      if (!ids3.length) return
      var dk = '批量-' + stamp().slice(-4)
      cardsSave(ctx, S.cards.map(function (x) {
        return S.selected[x.id] ? normCard(Object.assign({}, x, { deck: dk, updatedAt: nowTs() })) : x
      }))
      refresh(ctx, S)
      toast(ctx, ids3.length + ' 张改到牌组「' + dk + '」', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'page') {
      S.page = Math.max(0, S.page + num(value, 0))
      render(root, ctx, S)
      return
    }
    if (act === 'undo') {
      var u = undoGet(ctx)
      if (!u) { toast(ctx, '没有可撤销的操作', 'warn'); return }
      var merged = S.cards.slice()
      u.cards.forEach(function (c) { merged = upsertCard(merged, c) })
      cardsSave(ctx, merged)
      undoClear(ctx)
      refresh(ctx, S)
      toast(ctx, '已恢复 ' + u.cards.length + ' 张卡片', 'success')
      render(root, ctx, S)
      return
    }

    /* ── 编辑器 ── */
    if (act === 'ed-save' || act === 'ed-save-close') {
      var d = S.editDraft || {}
      var old = d.id ? findCard(S.cards, d.id) : null
      var card = normCard({
        id: d.id || '', front: d.front, back: d.back, tags: d.tags || [], deck: d.deck || '',
        createdAt: old ? old.createdAt : nowTs(), updatedAt: nowTs(), status: ''
      })
      var lc = lintCard(card)
      if (!lc.ok) { toast(ctx, lc.errors[0], 'warn'); return }
      cardsSave(ctx, upsertCard(S.cards, card))
      refresh(ctx, S)
      toast(ctx, '已保存', 'success')
      if (act === 'ed-save') {
        /* 连打模式：保留牌组与标签，清空正反面 */
        S.editDraft = { front: '', back: '', tags: card.tags.slice(), deck: card.deck, id: '' }
        saveDraft(ctx, S.editDraft)
        render(root, ctx, S)
        var ta = root.querySelector('[data-act="ed-front"]')
        if (ta && ta.focus) ta.focus()
      } else {
        S.editDraft = { front: '', back: '', tags: [], deck: card.deck, id: '' }
        saveDraft(ctx, S.editDraft)
        goto(root, ctx, S, 'library')
      }
      return
    }
    if (act === 'ed-cancel') {
      S.editDraft = { front: '', back: '', tags: [], deck: '', id: '' }
      saveDraft(ctx, S.editDraft)
      goto(root, ctx, S, 'library')
      return
    }
    if (act === 'ed-del') {
      var cur = S.editDraft && S.editDraft.id
      if (!cur) return
      var target = findCard(S.cards, cur)
      if (!target) return
      if (!confirmDo(ctx, '删除这张卡片？删完可以在卡片库撤销。')) return
      undoSet(ctx, [target], '删除卡片')
      cardsSave(ctx, S.cards.filter(function (x) { return x.id !== cur }))
      S.editDraft = { front: '', back: '', tags: [], deck: '', id: '' }
      saveDraft(ctx, S.editDraft)
      refresh(ctx, S)
      toast(ctx, '已删除，可撤销', 'info')
      goto(root, ctx, S, 'library')
      return
    }

    /* ── 导入 ── */
    if (act === 'imp-kind') {
      S.impKind = value === 'vocab' ? 'vocab' : 'mistake'
      S.impSel = {}
      S.cands = candidates(ctx, S.impKind, S.impQ)
      render(root, ctx, S)
      return
    }
    if (act === 'imp-sel') {
      var srid = el && el.getAttribute('data-id')
      if (!srid) return
      if (S.impSel[srid]) delete S.impSel[srid]
      else S.impSel[srid] = 1
      render(root, ctx, S)
      return
    }
    if (act === 'imp-sel-fresh') {
      S.impSel = {}
      S.cands.forEach(function (c) { if (!c.importedAs) S.impSel[c.srcId] = 1 })
      render(root, ctx, S)
      return
    }
    if (act === 'imp-clearsel') { S.impSel = {}; render(root, ctx, S); return }
    if (act === 'imp-do') {
      var pick = S.cands.filter(function (c) { return S.impSel[c.srcId] && !c.importedAs })
      if (!pick.length) { toast(ctx, '没有选中可导入的候选', 'warn'); return }
      var merged2 = S.cards.slice()
      pick.forEach(function (c) {
        merged2 = upsertCard(merged2, mkCard({
          front: c.front, back: c.back, tags: c.tags.slice(), deck: c.deck,
          srcId: c.srcId, srcKind: c.srcKind, status: c.status
        }))
      })
      cardsSave(ctx, merged2)
      S.impSel = {}
      refresh(ctx, S)
      S.cands = candidates(ctx, S.impKind, S.impQ)
      toast(ctx, '导入 ' + pick.length + ' 张，可去「卡片库」继续编辑', 'success')
      render(root, ctx, S)
      return
    }
    if (act === 'imp-json-do') {
      var ta2 = root.querySelector('[data-act="imp-json"]')
      importJSON(ctx, S, ta2 ? ta2.value : S.impJson)
      render(root, ctx, S)
      return
    }

    /* ── 导出 ── */
    if (act === 'do-export') { doCSV(ctx, S); render(root, ctx, S); return }
    if (act === 'export-json') { doJSON(ctx, S); return }
    if (act === 'preview-mode') { S.previewAll = value === '1'; render(root, ctx, S); return }
    if (act === 'ai-advice') { askAdvice(ctx, root, S); return }

    /* ── 设置 ── */
    if (act === 'cfg-opt') { cfgSet(ctx, { includeOptions: !S.cfg.includeOptions }); S.cfg = cfgGet(ctx); render(root, ctx, S); return }
    if (act === 'cfg-trap') { cfgSet(ctx, { includeTrap: !S.cfg.includeTrap }); S.cfg = cfgGet(ctx); render(root, ctx, S); return }
    if (act === 'clear-all') {
      if (!S.cards.length) { toast(ctx, '工坊本来就是空的', 'warn'); return }
      if (!confirmDo(ctx, '清空工坊全部 ' + S.cards.length + ' 张卡片？' + NL() + NL() + '这个操作不能撤销 —— 建议先「导出 JSON 备份」。')) return
      cardsSave(ctx, [])
      undoClear(ctx)
      refresh(ctx, S)
      toast(ctx, '工坊已清空', 'info')
      render(root, ctx, S)
      return
    }
  }

  /** 输入类：过程中不整页重绘（会丢焦点/光标），只更新状态与字数 */
  function onInput(ctx, S, root, el) {
    var act = el.getAttribute && el.getAttribute('data-act')
    if (!act) return
    if (act === 'q') { S.q = el.value; S.page = 0; rerenderBody(ctx, S, root); return }
    if (act === 'imp-q') { S.impQ = el.value; S.cands = candidates(ctx, S.impKind, S.impQ); rerenderBody(ctx, S, root); return }
    if (act === 'imp-json') { S.impJson = el.value; return }
    if (act === 'ed-front' || act === 'ed-back' || act === 'ed-deck' || act === 'ed-tags') {
      var d = S.editDraft || {}
      if (act === 'ed-front') d.front = el.value
      else if (act === 'ed-back') d.back = el.value
      else if (act === 'ed-deck') d.deck = el.value
      else d.tags = String(el.value).split(/[\s,，]+/).filter(Boolean).slice(0, TAGS_MAX)
      S.editDraft = d
      saveDraft(ctx, d)
      return
    }
    if (act === 'cfg-prefix') { cfgSet(ctx, { prefix: flat(el.value) || 'anki' }); return }
    if (act === 'cfg-page') { cfgSet(ctx, { pageSize: clamp(el.value, 5, 100, PAGE_DEF) }); S.cfg = cfgGet(ctx); return }
  }

  function rerenderBody(ctx, S, root) {
    var page = root.querySelector('[data-region="body"]')
    if (!page) { render(root, ctx, S); return }
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0]
    if (!cur) return
    try { page.innerHTML = cur.f(ctx, S) } catch (e) { render(root, ctx, S) }
  }

  function bindRegion(root, ctx, S) {
    /* 【踩过的坑】原先委托挂在 [data-region=body] 上 —— 但 tab 行在 region **外面**，
     * 点 tab 完全没反应（页面像死的）。委托必须挂在**包含 tab 的 root** 上：
     * root 的 innerHTML 整体重绘时监听会丢，所以用 __akBound 幂等标记只绑一次。 */
    var region = root
    if (!region || region.__akBound) return
    region.__akBound = true
    region.addEventListener('click', function (ev) {
      var t = ev.target
      for (var i = 0; i < 6 && t && t !== region; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        doAct(ctx, S, root, a, t.getAttribute('data-v'), t)
        return
      }
    })
    region.addEventListener('input', function (ev) { onInput(ctx, S, root, ev.target) })
    region.addEventListener('change', function (ev) {
      var el = ev.target
      if (!el || !el.getAttribute) return
      var a = el.getAttribute('data-act')
      if (a === 'filter') { S.filter = el.value; S.page = 0; rerenderBody(ctx, S, root) }
      else if (a === 'deck') { S.deck = el.value; S.page = 0; rerenderBody(ctx, S, root) }
      else if (a === 'sort') { S.sort = el.value; S.page = 0; rerenderBody(ctx, S, root) }
      else if (a === 'exp-deck') { S.expDeck = el.value; rerenderBody(ctx, S, root) }
      else if (a === 'exp-scope') { S.exportScope = el.value; rerenderBody(ctx, S, root) }
      else onInput(ctx, S, root, el)
    })
  }

  function render(root, ctx, S) {
    if (!root) return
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
        + esc((e && e.message) || e) + ' —— 切到「卡片库」还能继续用。</div></div>'
    }
    var undoBar = u
      ? '<div class="' + NS + 'note info" style="margin:0"><div><b>刚' + esc(u.label) + ' ' + u.cards.length + ' 张</b>'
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
    render(el, ctx, S)
    var onKey = function (ev) {
      if (ev.key === 'Escape' && S.view === 'editor') {
        S.editDraft = { front: '', back: '', tags: [], deck: '', id: '' }
        saveDraft(ctx, S.editDraft)
        goto(el, ctx, S, 'library')
      }
    }
    el.addEventListener('keydown', onKey)
    return function () {
      el.removeEventListener('keydown', onKey)
      el.innerHTML = ''
    }
  }

  /* ══════════════ 16. 面板 ══════════════ */

  function panel(ctx) {
    style(ctx)
    var cards = cardsGet(ctx)
    var ready = cards.filter(function (c) { return c.status === 'ready' }).length
    var empty = cards.filter(function (c) { return lintCard(c).errors.length }).length
    var hist = historyGet(ctx)
    return '<div class="' + NS + 'panel">'
      + '<div style="display:flex;justify-content:space-between"><span>' + I('shareOut', '卡') + ' 卡片工坊</span>'
      + '<span style="color:var(--text-secondary)">' + cards.length + ' 张</span></div>'
      + '<div>可导出 <b>' + ready + '</b> 张' + (empty ? ' · 缺项 <b>' + empty + '</b> 张' : '') + '</div>'
      + (hist.length ? '<div class="muted-sm" style="font-size:11px">上次导出：' + esc(trunc(hist[0].name, 24)) + '（' + hist[0].n + ' 张）</div>' : '')
      + '<div class="muted-sm" style="font-size:11px">CSV 用「分号 + 允许 HTML」导入 Anki。</div>'
      + '</div>'
  }

  /* ══════════════ 17. 注册 ══════════════ */

  var api = {
    id: PID,
    name: 'Anki 导出器',
    version: VERSION,
    author: '内置',
    desc: '卡片工坊：错题/单词 → 可编辑卡片（增删改、按来源去重、分组、批量）→ 预览 → 导出 Anki 分号 CSV；'
      + '支持 JSON 备份回环与删除撤销。卡片独立于错题本，改卡片不动源头数据。',
    tools: [{ id: 'anki-exporter-page', title: '卡片工坊', icon: '' + I('shareOut', '卡') + '', mount: function (el, ctx) { return mount(el, ctx) } }],
    panels: [{ id: 'ak-today', title: '卡片工坊', icon: '' + I('shareOut', '卡') + '', width: 300, height: 200, render: panel }],
    config: [
      { key: 'deckPrefix', label: '导出文件名前缀', type: 'text', default: 'anki' },
      { key: 'includeOptions', label: '正面带选项（导入时）', type: 'bool', default: true },
      { key: 'includeTrap', label: '背面带易错点（导入时）', type: 'bool', default: true }
    ],
    shortcuts: [{ key: 'alt+a', label: '打开卡片工坊', run: function (ctx) { try { ctx.api.goTool('anki-exporter-page') } catch (e) { } } }],
    queries: [
      { key: 'ak-count', label: '可导出条目', run: function (ctx) {
        var s = storeOf(ctx)
        var m = Array.isArray(s.mistakes) ? s.mistakes.length : 0
        var v = Array.isArray(s.vocab) ? s.vocab.length : 0
        var cards = cardsGet(ctx)
        return '卡片工坊里已有 ' + cards.length + ' 张卡片（可导出 '
          + cards.filter(function (c) { return c.status === 'ready' }).length
          + ' 张）。源头可导入：错题 ' + m + ' 条、单词 ' + v + ' 个。'
      } },
      { key: 'ak-lint', label: '卡片质量自检', run: function (ctx) {
        var l = lintAll(cardsGet(ctx))
        if (!l.total) return '卡片工坊还是空的，没有可自检的卡片。'
        if (!l.empty && !l.dup && !l.longFront) return '工坊里 ' + l.total + ' 张卡全部通过自检，可以直接导出。'
        return '自检发现问题：空卡 ' + l.empty + ' 张、正面重复 ' + l.dup + ' 张、正面过长 ' + l.longFront
          + ' 张（共 ' + l.total + ' 张）。建议先修再导出。'
      } },
      { key: 'ak-history', label: '最近导出记录', run: function (ctx) {
        var h = historyGet(ctx)
        if (!h.length) return '卡片工坊还没有导出过。'
        return '最近三次导出：' + h.slice(0, 3).map(function (x) {
          return timeText(x.at) + ' ' + x.n + ' 张'
        }).join('；') + '。'
      } },
      { key: 'ak-format', label: 'Anki CSV 的格式约定', run: function (ctx) {
        return '卡片工坊用分号分隔 CSV、字段包双引号、文件带 BOM（中文不乱码）。'
          + '导入 Anki 时选「分号」并勾「允许 HTML」。正面是问题，背面是答案。'
          + 'JSON 备份是唯一可回环的格式（CSV 只能单向导出）。'
      } },
      { key: 'ak-workflow', label: '卡片工坊怎么用', run: function (ctx) {
        var cards = cardsGet(ctx)
        return '卡片工坊是一个完整闭环：导入候选（错题/单词，按来源去重）→ 编辑（正反面/标签/牌组）'
          + '→ 预览（模拟 Anki 卡片）→ 导出（CSV 到 Anki，标已导出）→ 备份（JSON 可回环）。'
          + '当前有 ' + cards.length + ' 张：可导出 ' + cards.filter(function (c) { return c.status === 'ready' }).length
          + ' 张、缺项 ' + cards.filter(function (c) { return lintCard(c).errors.length }).length + ' 张。'
          + '卡片独立于错题本存储，改卡片不会改源头数据。'
      } }
    ],
    memory: '用户装有「卡片工坊」（Anki 导出器）：把错题/单词变成可编辑卡片，再导出分号 CSV 到 Anki。'
      + '它是**有自己业务实体的模块**——卡片存在插件本机，能增删改、去重、分组、撤销，独立于错题本。'
      + '用户问「导出 Anki」「做卡片」（ak-count）、「卡片质量」（ak-lint）、「怎么用」（ak-workflow）时可查。'
  }

  if (typeof window !== 'undefined' && window.__AK_DEBUG__) {
    window.__akInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, stamp: stamp,
      normCard: normCard, lintCard: lintCard, lintAll: lintAll, mkCard: mkCard,
      cardsGet: cardsGet, cardsSave: cardsSave, candidates: candidates,
      historyGet: historyGet, historyAdd: historyAdd, undoGet: undoGet, undoSet: undoSet,
      toCSV: toCSV, exportable: exportable, mount: mount, VIEWS: VIEWS, CARDS_MAX: CARDS_MAX
    }
  }

  PluginBus.register(api)
})()
