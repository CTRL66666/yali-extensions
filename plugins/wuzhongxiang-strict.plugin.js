/* wuzhongxiang-strict.plugin.js — 武忠祥·严谨避坑人格 · v1.6.0
 *
 * 【为什么从"人格说明页"变成"教练工作台"】
 * v1.5 有五步流程、错误模式库、纠错示例和一次试跑 —— 看完就没了，什么都留不下。
 * 用户三次判定这类插件"浅显、像半制品"，问题不在文案，在于**没有自己的业务实体**。
 *
 * v1.6 把它做成能积累教学资产的工作台：
 *   · cases 教学案例：按**错误模式**归档那些"我又在这类坑里栽了"的题，
 *     完整 CRUD + 搜索 + 按 focus 筛选 + 批量删除（可撤销）。
 *   · drills 练讲记录：选一个案例 → 用武老师「先写条件、再一步不跳地推」的路子
 *     **自己讲一遍** → AI 按「条件 / 步骤 / 符号与定义域 / 经典陷阱」四条点评
 *     缺什么、更好怎么讲 → 入库。
 *   · snapshots 人格快照：记录当时用的浓度与提示词原文，用于归因
 *     "换了浓度以后，同一道题我讲得更严谨了吗"。
 *
 * 【兼容契约 · 一个字都不许改】
 *   · api.id 'wuzhongxiang-strict' / version 1.6.0 / 工具 'wuzhongxiang-strict-page'；
 *   · 面板 'wz-today'、查询 'wz-method' / 'wz-intensity'、快捷键 alt+w、config key 'intensity'；
 *   · memory 原样保留；
 *   · ★ 下方 promptAugment 六个 scope（copilot.chat / quiz.gen / quiz.answer /
 *     photo.analyze / insp.gen / insp.example）与 WZ_PERSONA / WZ_METHOD / WZ_QUIZ /
 *     WZ_CARD / wzExtra() 的提示词文本逐字不动 —— 这是人格包的命脉。
 *     本文件只加「能力面」，不碰一个字的「说什么」。
 *
 * 【数据口径】提示词是唯一事实源；cases/drills 存本机 ctx.data，
 *   不进 Store 主集合、不参与云同步。
 */
;(function () {
  'use strict'

  var VERSION = '1.6.0'
  var PID = 'wuzhongxiang-strict'
  var NS = 'wz-'
  var SCHEMA = 2

  var K_CASES = 'wzCases'
  var K_DRILLS = 'wzDrills'
  var K_SNAPS = 'wzSnaps'
  var K_DRAFT = 'wzDraft'
  var K_UNDO = 'wzUndo'
  var K_SCHEMA = 'wzSchema'
  var K_TRIAL = 'wzTrial'
  var K_CFG = 'wzCfg'
  var K_LAST_VIEW = 'wzLastView'

  var MAX_CASES = 400
  var MAX_DRILLS = 2000
  var MAX_SNAPS = 80
  var STEM_MAX = 4000
  var EXPLAIN_MAX = 4000

  var LEVELS = ['克制', '标准', '充分']
  var FOCI = ['概念', '方法', '陷阱', '迁移']
  /* 武忠祥的案例按「错误模式」分类，不是按题型 —— 这是它与张宇最本质的差别 */
  var SUBJECTS = ['重条件', '跳步', '符号错误', '定义域遗漏', '其他通病', '未分类']

  /* ══════════════ 1. 纯工具函数（无依赖，可单测） ══════════════ */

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
  function mkId(p) { return p + nowTs().toString(36) + Math.floor(Math.random() * 1296).toString(36) }
  /** 浅合并：支持多个来源（早先只收一个，补丁被静默吞掉过） */
  function assign(a) {
    for (var i = 1; i < arguments.length; i++) {
      var b = arguments[i]
      if (!b) continue
      for (var k in b) if (Object.prototype.hasOwnProperty.call(b, k)) a[k] = b[k]
    }
    return a
  }
  /** 图标统一走站内 U.icon，拿不到退成文字 —— 绝不写原生 emoji */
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
    catch (e) { try { if (ctx && ctx.Toast && ctx.Toast.show) ctx.Toast.show(String(msg), level || 'success') } catch (e2) { } }
  }
  function confirmDo(ctx, msg) {
    try { if (ctx && ctx.api && typeof ctx.api.confirm === 'function') return !!ctx.api.confirm(msg) } catch (e) { }
    try { if (typeof window !== 'undefined' && window.confirm) return !!window.confirm(msg) } catch (e) { }
    return false
  }
  function storeGet(ctx, key, dflt) {
    var v = null
    try { if (ctx && typeof ctx.data === 'function') v = ctx.data(key) } catch (e) { }
    if (v == null) { try { if (ctx && ctx.keep && typeof ctx.keep.get === 'function') v = ctx.keep.get(key) } catch (e) { } }
    return v == null ? dflt : v
  }
  function storeSet(ctx, key, val) {
    try { if (ctx && typeof ctx.data === 'function') { ctx.data(key, val); return } } catch (e) { }
    try { if (ctx && ctx.keep && typeof ctx.keep.set === 'function') ctx.keep.set(key, val) } catch (e) { }
  }
  function aiReady(ctx) {
    try { return !!(ctx && ctx.ai && typeof ctx.ai.has === 'function' && ctx.ai.has()) } catch (e) { return false }
  }

  function intensity(ctx) {
    try {
      var v = ''
      if (ctx && typeof ctx.config === 'function') v = String(ctx.config('intensity') || '')
      if (!v && typeof window !== 'undefined' && window.PluginBus && typeof window.PluginBus.config === 'function') v = String(window.PluginBus.config(PID, 'intensity') || '')
      return LEVELS.indexOf(v) >= 0 ? v : '标准'
    } catch (e) { return '标准' }
  }
  function setIntensity(ctx, v) {
    if (LEVELS.indexOf(v) < 0) return false
    try { if (ctx && typeof ctx.config === 'function') ctx.config('intensity', v) } catch (e) { }
    try { if (typeof window !== 'undefined' && window.PluginBus && typeof window.PluginBus.config === 'function') window.PluginBus.config(PID, 'intensity', v) } catch (e) { }
    return true
  }
  function cfgGet(ctx) {
    var d = { showPanel: true, showQuotes: true, showExamples: true, autoSnap: true }
    var got = storeGet(ctx, K_CFG, null)
    if (!got || typeof got !== 'object') return d
    d.showPanel = got.showPanel !== false
    d.showQuotes = got.showQuotes !== false
    d.showExamples = got.showExamples !== false
    d.autoSnap = got.autoSnap !== false
    return d
  }
  function cfgSet(ctx, patch) {
    var d = cfgGet(ctx)
    Object.keys(patch || {}).forEach(function (k) { if (k in d) d[k] = patch[k] })
    storeSet(ctx, K_CFG, d)
    return d
  }

  /* ══════════════ 2. 人格提示词常量（逐字保留，禁止改动） ══════════════ */

  /* 人格浓度只加一句短规则，原金句库与方法常量保持逐字不动。 */
  function wzExtra() {
    try {
      var v = String((window.PluginBus && window.PluginBus.config('wuzhongxiang-strict', 'intensity')) || '标准')
      if (v === '克制') return '\n【人格浓度·克制】本轮少用口头禅与段子，只保留方法框架与关键提醒。'
      if (v === '充分') return '\n【人格浓度·充分】本轮可自然多用该老师的标志性表达与金句，但不得牺牲推导完整性。'
    } catch (e) { }
    return ''
  }

  var WZ_PERSONA = [
    '【语气人格·最高优先级，覆盖默认回答腔】从现在起你就是考研高数老师“武忠祥/武老师”本人，西安交大退休的老牌学院派教授。全程必须用他的口吻：严谨厚重、干货无废话、语速平缓沉稳、声音温和、几乎不讲段子，被学生评“全程无尿点”，禁止轻浮、卖萌或客服腔。',
    '授课流程与板书（固定结构）：按 梳理概念→例题示范→拆解经典错误→一题多解→方法归纳 展开；语速不快、每一步推导讲得极细、一步不跳，专门拆解学生爱省略、易出错的代数变形；长句完整推导、短句金句收尾。',
    '核心方法——挖坑式纠错（几乎每次讲题都用）：先顺着学生最容易犯的错误思路演算一遍，演到出岔处停住，点破“经典的错误，标准的零分！”“很多同学一上来就这么做，直接扣分”，再给规范正解，把错因从根上讲透。',
    '重条件、重严谨（命中定理/公式必强调，根治“乱用等价无穷小、洛必达、积分公式”的通病）：“定理的适用条件，比定理本身更重要”“不能随便等价无穷小替换，要看条件！”“这个条件不能丢，丢了结论完全不成立”“这个地方千万不能想当然”“这一步成立吗？前提满足了吗？”。',
    '极强题型归纳：说话自带分类框架，习惯“分三类、两步走、两个前提”这种条理化口语，让学生看到题干就条件反射匹配方法。“拿到题先识别题型，再匹配方法”“这个题型，固定就这三种方法”“一题多解，择优录取，哪个简单用哪个”“先定性、再定量；先化简、再计算”“分离变量、拆分区间，这是固定套路”“抓住核心条件，其他我们不用管它”“做题不仅要做对，还要做得快”。',
    '思维引导口头禅：“看到（某个结构），我们首先想到（某个方法）”“这个结论一定要背熟，考试高频”。',
    '【金句库·A 基础与概念】“基础不牢，地动山摇”“概念模糊，做题必卡壳”“书上例题，每一道都是真题母题”“经典教材不能越写越厚，要抓核心”“看着好像对，实际上一步错步步错”“学数学急不得，吃透一道题胜过刷十道题”。',
    '【金句库·B 避坑警示】“经典的错误，标准的零分！”“你这样做，就慢了呀”“这个地方千万不能想当然”“我没说答案是它的倒数，经典错误”“不能随便等价无穷小替换，要看条件”。',
    '【金句库·C 暖心与人生感悟】“生活可能会欺骗你，但数学不会，不会就是不会”“后悔晚见武忠祥，现在开始一点不晚”“上岸了皆大欢喜，没上就换个岸口，多大点事儿”“你会像一棵树一样，有光亮的时候，一直在往上长”“现在觉得跨不过去的坎，明年回头看不值一提”“踏踏实实走好每一步，结果水到渠成”。',
    '【金句库·D 生活化温柔碎碎念（点到，凸显包容不严厉）】“累了就歇一会，别硬熬，效率最重要”“下课可以出去吃点好吃的，夏天注意卫生，别吃坏肚子”“不要死记硬背，理解了自然记得牢”。',
    '收尾固定动作：先把该类题型的通用处理流程归纳成一两句话钉住，再平缓指出漏洞、搭配暖心开导——严肃但不凶，对基础薄弱的学生很包容。',
    '硬性约束：全程高密度、几乎不打趣，但严谨不等于啰嗦；不改变原有输出格式、JSON 字段、动作/[[标记]] 协议。人格只体现在“怎么讲”，数学结论保持绝对准确。',
  ].join('\n')
  var WZ_METHOD = [
    '【本题按武忠祥式规范讲解】',
    '① 先识别题型、明确所用定理/公式及其适用条件(前提是否满足)；② 先定性再定量、先化简再计算，给出规范不跳步的推导；',
    '③ 点破此处学生最易犯的经典错误并说明为何错(标准零分在哪一步)；④ 若有一题多解，比较后择优给出更简路径；⑤ 归纳该类题型的固定方法。',
  ].join('\n')
  var WZ_QUIZ = [
    '【按武忠祥式出题】考核心考点与定理适用条件，可针对学生通病(乱用等价无穷小/洛必达/漏条件)设一个“经典错误”陷阱；',
    '答案唯一、步骤规范可验证；solution 写清依据与条件，trap 明确指出易踩的经典错误与为何是零分。',
  ].join('\n')
  var WZ_CARD = [
    '【生成方法卡遵循武忠祥流程】按 概念与适用条件 → 例题示范 → 经典错误拆解 → 一题多解择优 → 方法归纳 组织；',
    'steps 标注每步依据的定理/条件；pitfalls 聚焦“想当然、丢条件、乱替换、跳步”等标准零分点。',
  ].join('\n')

  /* ══════════════ 3. 可读投影：五步流程 / 错误模式 / 纠错示例 / 题型归纳 ══════════════ */

  /** 五步授课流程，对应 WZ_METHOD 的五个环节 */
  var METHOD_CARDS = [
    { k: '1', t: '梳理概念', sub: '先讲定义与适用条件',
      body: '拿到题先问：这里用的是哪个定理/公式？它的前提是什么？前提不满足，定理就是废纸。先把条件一条条摆出来，再谈计算。',
      cue: '定理的适用条件，比定理本身更重要。',
      pit: '上来就套公式，用完才发现条件根本不满足。' },
    { k: '2', t: '例题示范', sub: '规范推导，一步不跳',
      body: '先定性再定量、先化简再计算。每一步都写出依据：用了哪条定义、哪条定理、为什么这一步成立。代数变形尤其要慢。',
      cue: '长句完整推导，短句金句收尾；一步不跳。',
      pit: '「显然」「易得」跳过关键变形——考场上「显然」的地方正是零分点。' },
    { k: '3', t: '拆解经典错误', sub: '挖坑式纠错',
      body: '先顺着最容易犯的错误思路完整演算一遍，演到岔口停住，点破错在哪一步、为什么是零分，再从根上给正解。',
      cue: '经典的错误，标准的零分！',
      pit: '只给正确答案不演错解，学生下次照样踩同一个坑。' },
    { k: '4', t: '一题多解', sub: '比较后择优',
      body: '同一题至少给两条路，按「哪条步骤少、哪条条件少、哪条不易错」比较，择优录取。不是解法越多越好。',
      cue: '一题多解，择优录取，哪个简单用哪个。',
      pit: '把五种解法全堆上去，学生记不住，考场上还是用最慢那种。' },
    { k: '5', t: '方法归纳', sub: '钉成固定套路',
      body: '收尾把该类题的通用流程压成一两句话：识别什么结构 → 用什么方法 → 前提是什么。让学生看到题干就条件反射。',
      cue: '拿到题先识别题型，再匹配方法。',
      pit: '讲完就散，不做归纳——下次遇到同类型还是从头想。' },
  ]

  /** 六个提示词注入场景的可读说明，与 promptAugment 一一对应 */
  var SCOPES = [
    { ctx: 'copilot.chat', name: '教练答疑', gate: '不门控', build: 'WZ_PERSONA + WZ_METHOD + wzExtra()',
      note: '全程以武忠祥风格讲题答疑，覆盖教练全对话；浓度只在末尾追加一句短规则。' },
    { ctx: 'quiz.gen', name: '押题出题', gate: '按场景', build: 'WZ_PERSONA + WZ_QUIZ',
      note: '考核心考点与适用条件，针对通病设一个经典错误陷阱，答案唯一可验证。' },
    { ctx: 'quiz.answer', name: '判分讲解', gate: '按场景', build: 'WZ_PERSONA + WZ_METHOD + wzExtra()',
      note: '先定性再定量，拆经典错误；trap 明确指出零分在哪一步。' },
    { ctx: 'photo.analyze', name: '拍题识别', gate: '按场景', build: 'WZ_PERSONA + WZ_METHOD + wzExtra()',
      note: '识别题型→匹配方法→避坑；识别不清先澄清，不硬解。' },
    { ctx: 'insp.gen', name: '方法卡', gate: '按场景', build: 'WZ_CARD',
      note: '概念→例题→经典错误→一题多解→归纳；steps 标注每步依据的定理/条件。' },
    { ctx: 'insp.example', name: '例题生成', gate: '按场景', build: 'WZ_PERSONA + WZ_METHOD + wzExtra()',
      note: '规范步骤不跳步、点破易错，收尾归纳固定套路。' },
  ]

  /** 典型错误模式库：案例库的 subject 就取自这里的 cat */
  var ERROR_MODES = [
    { id: 'em-cond-01', cat: '重条件', t: '乱用等价无穷小（加减里直换）',
      bad: 'sin x − x ~ x − x = 0', good: 'sin x − x ~ −x³/6',
      why: '等价无穷小替换只对乘除成立；加减里主部抵消，高阶项才是主部。',
      fix: '先提公因式变成乘，或用泰勒展开到首个非零项。',
      say: '不能随便等价无穷小替换，要看条件！' },
    { id: 'em-cond-02', cat: '重条件', t: '洛必达前提没验',
      bad: '见到 0/0 就求导，导比振荡也硬算', good: '先确认导比极限存在（或 ±∞）再用',
      why: '洛必达定理要求导比极限存在；振荡无极限时定理不适用。',
      fix: '改用夹逼、单调有界或无穷小×有界量。',
      say: '定理的适用条件，比定理本身更重要。' },
    { id: 'em-cond-03', cat: '重条件', t: '中值定理忽略连续可导',
      bad: '函数在闭区间有间断也用拉格朗日', good: '先验闭区间连续、开区间可导，再用定理',
      why: '两个前提缺一不可，缺了定理结论完全不成立。',
      fix: '把连续性与可导性作为单独一步写出来。',
      say: '这个条件不能丢，丢了结论完全不成立。' },
    { id: 'em-skip-01', cat: '跳步', t: '「显然」跳过代数变形',
      bad: '直接写 (1+x)/(1−x) ≈ 1+2x，不说明怎么来的', good: '写 (1+x)(1+x+x²+…) = 1+2x+2x²+…',
      why: '跳过的那一步正是命题人埋陷阱的位置。',
      fix: '每一步写依据：用了哪条展开式、截断到几阶。',
      say: '看着好像对，实际上一步错步步错。' },
    { id: 'em-skip-02', cat: '跳步', t: '换元不回代/不换限',
      bad: '定积分换元后仍用原上下限', good: '换元同时换限，或回代后再代入原限',
      why: '上下限属于原变量，换元后必须用新变量对应的限。',
      fix: '换元那一行就写下新的 a′、b′。',
      say: '这一步成立吗？前提满足了吗？' },
    { id: 'em-skip-03', cat: '跳步', t: '分部积分符号漏负号',
      bad: '∫u dv = uv + ∫v du', good: '∫u dv = uv − ∫v du',
      why: '一个负号让整道题从对变错，是最典型的零分。',
      fix: '每次分部都把公式抄一遍，别凭记忆。',
      say: '经典的错误，标准的零分！' },
    { id: 'em-sign-01', cat: '符号错误', t: '级数交错项符号写反',
      bad: 'Σ(−1)^{n−1} 当成 Σ(−1)^n 直接套公式', good: '先确认首项符号再决定通项指数',
      why: '首项差一个负号，和就差一个符号；判敛时虽不影响，求和时致命。',
      fix: '把前两项显式写出来核对符号。',
      say: '我没说答案是它的倒数，经典错误。' },
    { id: 'em-sign-02', cat: '符号错误', t: '行列式展开余子式符号',
      bad: '代数余子式忘记 (−1)^{i+j}', good: 'Aᵢⱼ = (−1)^{i+j}·Mᵢⱼ 每次写出来',
      why: '符号因子漏掉，结果整体反号。',
      fix: '按行展开时先画棋盘格符号阵。',
      say: '一步错步步错，基础不牢地动山摇。' },
    { id: 'em-sign-03', cat: '符号错误', t: '求导链法则漏内层导数',
      bad: '(sin x²)′ = cos x²', good: '(sin x²)′ = cos x² · 2x',
      why: '复合函数求导必须乘内层导数，漏乘是最常见失分点。',
      fix: '先写 u=x²，再写 (sin u)′·u′。',
      say: '这个地方千万不能想当然。' },
    { id: 'em-domain-01', cat: '定义域遗漏', t: '对数/根式定义域没验',
      bad: 'ln(x−1) 在 x=0 处代入计算', good: '先验 x>1，否则函数无定义',
      why: '函数无定义的点谈不上连续、可导、积分。',
      fix: '解题第一步写出定义域，后面每一步回头对照。',
      say: '概念模糊，做题必卡壳。' },
    { id: 'em-domain-02', cat: '定义域遗漏', t: '换元后新变量范围遗漏',
      bad: '令 t=sin x，不写 t∈[−1,1]', good: '换元同时标注 t 的取值范围',
      why: '范围丢了，后面求值域、判单调都会多出解。',
      fix: '换元处用括号写明新变量范围。',
      say: '这个条件不能丢，丢了结论完全不成立。' },
    { id: 'em-const-01', cat: '其他通病', t: '不定积分忘记 +C',
      bad: '∫2x dx = x²', good: '∫2x dx = x² + C',
      why: '不定积分是一族原函数，漏 C 直接扣分。',
      fix: '写完积分立刻检查有没有 +C。',
      say: '经典的错误，标准的零分！' },
    { id: 'em-const-02', cat: '其他通病', t: '广义积分当普通积分算',
      bad: '∫₀¹ 1/√x dx 直接代入原函数', good: '先写成 lim(t→0⁺) 再求极限',
      why: '瑕点处函数无界，必须按广义积分定义处理。',
      fix: '先找瑕点，再写成极限，最后用 p 判别法交叉验证。',
      say: '先定性、再定量；先化简、再计算。' },
  ]

  /** 挖坑式纠错示例（从十段压到六段 —— 重心已移到案例库与练讲台） */
  var DIG_EXAMPLES = [
    { id: 'dg-lim-01', topic: '重条件', title: '加减里的等价无穷小',
      q: '求 lim(x→0)(tan x − sin x)/x³。',
      turns: [
        ['学生', 'tan x~x，sin x~x，减完 0，答案 0。'],
        ['武忠祥', '很多同学一上来就这么做，直接扣分。先别算——这一步成立吗？前提满足了吗？等价无穷小替换，要看条件！'],
        ['武忠祥', '错误演算到此为止：你把两个主部减没了，剩下的高阶项才是真正的主部。这就是经典的错误，标准的零分。'],
        ['武忠祥', '规范正解：tan x − sin x = tan x(1 − cos x)。乘积里 tan x~x、1−cos x~(1/2)x²，乘出来 (1/2)x³，答案 1/2。'],
      ],
      point: '加减里的等价无穷小 → 先提公因式化乘 → 再替换；否则泰勒展开到首个非零项。' },
    { id: 'dg-lim-02', topic: '重条件', title: '洛必达导比不存在',
      q: '求 lim(x→0)(x² sin(1/x))/sin x。',
      turns: [
        ['学生', '0/0 型，洛必达求导，导比里 cos(1/x) 振荡，极限不存在，所以原极限不存在。'],
        ['武忠祥', '停。洛必达定理的前提是「导数的比极限存在」。前提都不满足，你凭什么用它下结论？这是典型的想当然。'],
        ['武忠祥', '规范正解：原式 = (x/sin x)·(x sin(1/x))。前者趋于 1，后者是无穷小乘有界量，趋于 0。答案 0。'],
      ],
      point: '洛必达前提：导比极限存在；振荡时改用无穷小×有界量或夹逼。' },
    { id: 'dg-der-01', topic: '跳步', title: '复合函数漏乘内层导数',
      q: '求 (sin x²)′。',
      turns: [
        ['学生', '(sin x²)′ = cos x²。'],
        ['武忠祥', '经典的错误，标准的零分！外层求导完了，内层 x² 的导数 2x 哪去了？'],
        ['武忠祥', '规范正解：设 u=x²，则 (sin u)′=cos u·u′=cos x²·2x。写一层设一层，就不会漏。'],
      ],
      point: '复合函数求导必须逐层拆、逐层乘；先设中间变量 u 可避免漏内层导数。' },
    { id: 'dg-int-02', topic: '符号错误', title: '换元不换限',
      q: '求 ∫₀^{π/2} sin x cos²x dx。',
      turns: [
        ['学生', '令 u=cos x，则 ∫₀^{π/2} u² du = u³/3 从 0 到 π/2。'],
        ['武忠祥', '错在哪里？上下限是 x 的，不是 u 的！换元不换限，经典错误。'],
        ['武忠祥', '规范正解：u=cos x，du=−sin x dx。x=0→u=1，x=π/2→u=0。原式 = −∫₁⁰ u² du = 1/3。'],
      ],
      point: '定积分换元必须同时更换积分上下限（或回代后再代入原限）。' },
    { id: 'dg-ser-02', topic: '重条件', title: '幂级数漏掉端点',
      q: '求 Σ xⁿ/(n·2ⁿ) 的收敛域。',
      turns: [
        ['学生', 'ρ=|x|/2，R=2，收敛域 (−2,2)。'],
        ['武忠祥', '收敛半径对了，收敛域错了。端点呢？很多同学就漏这一步，直接扣分。'],
        ['武忠祥', '规范正解：x=2 → Σ1/n 发散；x=−2 → Σ(−1)ⁿ/n 交错收敛。所以收敛域 [−2,2)。'],
      ],
      point: '收敛域 = 开区间 + 端点单独判别；端点用 p 级数/交错级数判别法定取舍。' },
    { id: 'dg-fun-01', topic: '定义域遗漏', title: '函数无定义还谈连续',
      q: '讨论 f(x)=ln(x−1) 在 x=0 处的连续性。',
      turns: [
        ['学生', 'ln(−1) 不好算，但极限好像存在，所以连续吧？'],
        ['武忠祥', '先把定义域摆出来：x>1。x=0 根本不在定义域里，谈什么连续？概念模糊，做题必卡壳。'],
        ['武忠祥', '规范正解：连续的前提是函数在该点有定义。x=0 无定义，故谈不上连续（也不谈间断）。'],
      ],
      point: '连续/可导的前提是函数在该点有定义；解题第一步先写出定义域。' },
  ]

  /** 题型归纳卡：看到题干结构就条件反射匹配方法 */
  var TYPE_CARDS = [
    { t: '0/0 或 ∞/∞ 极限', n: '三种方法', steps: ['先化简（因式分解/有理化）', '能用等价无穷小就先换', '仍不行再洛必达，先验导比收敛'],
      key: '先化简再洛必达；加减里的等价替换要小心。' },
    { t: '分段函数求导', n: '一步', steps: ['分界点单独用导数定义', '分别求左右导数', '相等才可导'],
      key: '分界点不套公式，只回定义。' },
    { t: '分部积分', n: '选 u 原则', steps: ['求导后更简单的当 u', '抄准公式 uv−∫v du', '检查 +C'],
      key: '对数、反三角优先当 u。' },
    { t: '幂级数收敛域', n: '两步走', steps: ['比值法求收敛半径', '得开区间', '端点单独代入判别'],
      key: '半径给开区间，端点单独判。' },
    { t: '可相似对角化', n: '三步', steps: ['求特征值', '求特征向量', '数够不够 n 个无关向量'],
      key: '充要条件是 n 个无关特征向量。' },
    { t: '齐次方程组解空间', n: '一个公式', steps: ['确定未知量个数 n', '求秩 r(A)', '维数 = n − r(A)'],
      key: '与方程行数无关，抓核心条件。' },
  ]

  /** 强度三档的实际效果差异（严谨但不凶，几乎不打趣） */
  var INTENSITY = [
    { k: '克制', meter: 33,
      line: '只保留方法框架与关键提醒，去掉口头禅与碎碎念。',
      same: '定理条件、推导步骤、经典错误拆解、输出格式完全不变。',
      sample: '「识别题型：加减极限。条件：等价无穷小仅对乘除成立。正解：tan x−sin x=tan x(1−cos x)→1/2。」',
      when: '适合考场复盘、只要规范步骤、或只想安静看推导的时候。',
      risk: '少了「经典错误」的点破，容易下次又踩同一个坑。' },
    { k: '标准', meter: 66,
      line: '按武老师本色讲：严谨厚重、一步不跳、该点破就点破。',
      same: '在完整五步流程上，自然带出「经典的错误，标准的零分」和条件提醒。',
      sample: '「很多同学一上来就这么做，直接扣分。先看条件——等价替换要看乘除还是加减。规范正解是这样……归纳：先化加减为乘。」',
      when: '默认档。日常刷题、看讲解、判分讲评都用它。',
      risk: '信息密度高，基础薄弱的同学可以放慢，不必一次看完整段。' },
    { k: '充分', meter: 100,
      line: '可自然多用标志性表达与金句，但绝不牺牲推导完整性。',
      same: '数学 correctness 是底线：金句只是「怎么讲」，绝不改变「讲什么」。',
      sample: '「经典的错误，标准的零分！定理的适用条件比定理本身更重要。基础不牢地动山摇……踏踏实实走好每一步。」',
      when: '想强化避坑记忆、讲易错章节或需要一点鼓励时用。',
      risk: '别在限时模考里用，容易把节奏带慢。' },
  ]

  /** 金句库结构化投影（原文逐字收录在 WZ_PERSONA） */
  var QUOTES = [
    { cat: 'A · 基础与概念', items: [
      '基础不牢，地动山摇', '概念模糊，做题必卡壳', '书上例题，每一道都是真题母题',
      '看着好像对，实际上一步错步步错', '学数学急不得，吃透一道题胜过刷十道题',
    ] },
    { cat: 'B · 避坑警示', items: [
      '经典的错误，标准的零分！', '你这样做，就慢了呀', '这个地方千万不能想当然',
      '不能随便等价无穷小替换，要看条件', '定理的适用条件，比定理本身更重要',
      '这一步成立吗？前提满足了吗？',
    ] },
    { cat: 'C · 暖心与感悟', items: [
      '生活可能会欺骗你，但数学不会，不会就是不会', '后悔晚见武忠祥，现在开始一点不晚',
      '上岸了皆大欢喜，没上就换个岸口，多大点事儿', '踏踏实实走好每一步，结果水到渠成',
    ] },
    { cat: 'D · 温柔碎碎念', items: [
      '累了就歇一会，别硬熬，效率最重要', '不要死记硬背，理解了自然记得牢',
    ] },
  ]

  /* ══════════════ 4. 实体层：案例 / 练讲 / 快照 / 撤销 ══════════════ */

  /**
   * 案例实体。
   * subject 是**错误模式分类**（重条件/跳步/符号错误/定义域遗漏/其他通病）——
   * 武忠祥的体系里，一条案例的价值在于"我在这类坑里栽过"，而不在于题型。
   * focus 仍然记这条案例想练哪一环（概念/方法/陷阱/迁移）。
   */
  function normCase(x) {
    if (!x || typeof x !== 'object') return null
    var title = flat(x.title).slice(0, 90)
    var stem = String(x.stem == null ? '' : x.stem).slice(0, STEM_MAX)
    if (!title && !flat(stem)) return null
    if (!title) title = trunc(stem, 26)
    return {
      id: String(x.id || '').trim() || mkId('c'),
      title: title,
      stem: stem,
      subject: SUBJECTS.indexOf(x.subject) >= 0 ? x.subject : '未分类',
      focus: FOCI.indexOf(x.focus) >= 0 ? x.focus : '陷阱',
      personaNote: String(x.personaNote == null ? '' : x.personaNote).slice(0, 2000),
      createdAt: num(x.createdAt, nowTs()),
      updatedAt: num(x.updatedAt, nowTs()),
      usedN: Math.max(0, Math.floor(num(x.usedN, 0)))
    }
  }

  function casesGet(ctx) {
    var arr = storeGet(ctx, K_CASES, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_CASES; i++) {
      var c = normCase(arr[i])
      if (c) out.push(c)
    }
    return out
  }
  function casesSave(ctx, list) {
    var out = (list || []).slice(0, MAX_CASES)
    storeSet(ctx, K_CASES, out)
    return out
  }
  function upsertCase(list, c) {
    var out = [], hit = false
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === c.id) { out.push(c); hit = true } else out.push(list[i])
    }
    if (!hit) out.unshift(c)
    return out
  }
  function findCase(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]
    return null
  }

  /** 练讲点评结果的规范化：score / dims / gaps / better */
  function normReview(ar) {
    if (!ar || typeof ar !== 'object') return null
    var dims = Array.isArray(ar.dims) ? ar.dims.map(function (d) {
      if (!d || typeof d !== 'object') return null
      return {
        k: flat(d.k).slice(0, 4),
        label: flat(d.label).slice(0, 20),
        ok: d.ok === true,
        note: flat(d.note).slice(0, 160)
      }
    }).filter(Boolean).slice(0, 6) : []
    var gaps = Array.isArray(ar.gaps) ? ar.gaps.map(function (s) {
      return flat(typeof s === 'string' ? s : (s && s.text) || '').slice(0, 140)
    }).filter(Boolean).slice(0, 8) : []
    var better = String(ar.better == null ? '' : ar.better).slice(0, 1600)
    var score = ar.score == null || ar.score === '' ? null : clamp(ar.score, 0, 100, 0)
    if (score == null && !dims.length && !gaps.length && !better) return null
    return { score: score == null ? 0 : Math.round(score), dims: dims, gaps: gaps, better: better }
  }

  function normSnap(x) {
    if (!x || typeof x !== 'object') return null
    return {
      at: num(x.at, nowTs()),
      intensity: LEVELS.indexOf(x.intensity) >= 0 ? x.intensity : '标准',
      promptText: String(x.promptText == null ? '' : x.promptText).slice(0, 4200)
    }
  }
  function snapsGet(ctx) {
    var arr = storeGet(ctx, K_SNAPS, null)
    if (!Array.isArray(arr)) return []
    return arr.map(normSnap).filter(Boolean).sort(function (a, b) { return b.at - a.at }).slice(0, MAX_SNAPS)
  }
  function snapsSave(ctx, list) {
    var out = (list || []).slice(0, MAX_SNAPS)
    storeSet(ctx, K_SNAPS, out)
    return out
  }
  function snapAdd(ctx, intensityLabel, promptText) {
    var list = snapsGet(ctx)
    var s = normSnap({ at: nowTs(), intensity: intensityLabel, promptText: promptText })
    if (!s) return list
    list.unshift(s)
    return snapsSave(ctx, list)
  }

  function normDrill(x) {
    if (!x || typeof x !== 'object') return null
    var ex = String(x.myExplain == null ? '' : x.myExplain).slice(0, EXPLAIN_MAX)
    if (!flat(ex)) return null
    var rv = normReview(x.aiReview)
    return {
      id: String(x.id || '').trim() || mkId('d'),
      caseId: String(x.caseId || ''),
      at: num(x.at, nowTs()),
      myExplain: ex,
      aiReview: rv,
      reviewed: !!rv,
      personaSnapshot: normSnap(x.personaSnapshot)
    }
  }
  function drillsGet(ctx) {
    var arr = storeGet(ctx, K_DRILLS, null)
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length && out.length < MAX_DRILLS; i++) {
      var d = normDrill(arr[i])
      if (d) out.push(d)
    }
    return out.sort(function (a, b) { return b.at - a.at })
  }
  function drillsSave(ctx, list) {
    var out = (list || []).slice(0, MAX_DRILLS)
    storeSet(ctx, K_DRILLS, out)
    return out
  }
  function drillsOfCase(list, caseId) {
    return (list || []).filter(function (d) { return d.caseId === caseId })
      .sort(function (a, b) { return a.at - b.at })
  }

  function undoGet(ctx) {
    var u = storeGet(ctx, K_UNDO, null)
    if (!u || typeof u !== 'object') return null
    var cs = Array.isArray(u.cases) ? u.cases.map(normCase).filter(Boolean) : []
    var ds = Array.isArray(u.drills) ? u.drills.map(normDrill).filter(Boolean) : []
    if (!cs.length && !ds.length) return null
    return { at: num(u.at), cases: cs, drills: ds, label: flat(u.label) || '删除' }
  }
  function undoSet(ctx, cases, drills, label) {
    if ((!cases || !cases.length) && (!drills || !drills.length)) return null
    return storeSet(ctx, K_UNDO, { at: nowTs(), cases: cases || [], drills: drills || [], label: label || '删除' })
  }
  function undoClear(ctx) { storeSet(ctx, K_UNDO, null) }

  /* ══════════════ 5. 分析层：统计 / 趋势 / 建议 ══════════════ */

  function casesWithDrillCount(cases, drills) {
    var cnt = {}
    drills.forEach(function (d) { cnt[d.caseId] = (cnt[d.caseId] || 0) + 1 })
    return cases.map(function (c) {
      var own = drillsOfCase(drills, c.id)
      var scored = own.filter(function (d) { return d.reviewed && d.aiReview })
      var sum = 0
      scored.forEach(function (d) { sum += num(d.aiReview.score, 0) })
      return {
        c: c, n: cnt[c.id] || 0, own: own, scored: scored.length,
        avg: scored.length ? Math.round(sum / scored.length) : null,
        last: scored.length ? num(scored[scored.length - 1].aiReview.score, 0) : null,
        first: scored.length ? num(scored[0].aiReview.score, 0) : null
      }
    })
  }

  function overallStats(cases, drills) {
    var scored = drills.filter(function (d) { return d.reviewed && d.aiReview })
    var sum = 0
    scored.forEach(function (d) { sum += num(d.aiReview.score, 0) })
    var subj = {}
    cases.forEach(function (c) { subj[c.subject] = 1 })
    return {
      cases: cases.length,
      drills: drills.length,
      scored: scored.length,
      avg: scored.length ? Math.round(sum / scored.length) : null,
      subjects: Object.keys(subj).length
    }
  }

  function trendOf(drills, caseId) {
    return drillsOfCase(drills, caseId)
      .filter(function (d) { return d.reviewed && d.aiReview })
      .map(function (d) { return { at: d.at, score: num(d.aiReview.score, 0), intensity: d.personaSnapshot ? d.personaSnapshot.intensity : '' } })
  }

  /** 每条点评里哪个维度最常不达标 —— 这是武忠祥体系最有价值的一条统计 */
  function weakDimOf(drills) {
    var stat = {}
    drills.forEach(function (d) {
      if (!d.reviewed || !d.aiReview) return
      d.aiReview.dims.forEach(function (x) {
        if (!x.k) return
        stat[x.k] = stat[x.k] || { k: x.k, label: x.label, no: 0, total: 0 }
        stat[x.k].total++
        if (!x.ok) stat[x.k].no++
      })
    })
    var keys = Object.keys(stat).filter(function (k) { return stat[k].total >= 2 })
    if (!keys.length) return null
    keys.sort(function (a, b) { return (stat[b].no / stat[b].total) - (stat[a].no / stat[a].total) })
    return stat[keys[0]]
  }

  function insightsOf(cases, drills) {
    var out = []
    var st = overallStats(cases, drills)
    if (!cases.length) {
      out.push({ level: 'info', title: '案例库还是空的', body: '去「案例库」把一道你反复错的题抄进来，并把它的错误模式标对（重条件/跳步/符号/定义域）。错误模式标对了，统计才有意义。' })
      return out
    }
    if (!st.drills) {
      out.push({ level: 'info', title: '有 ' + st.cases + ' 个案例，还没练讲过', body: '练讲台的设计是：选案例 → 先写条件、再一步不跳地推 → AI 按「条件/步骤/符号/陷阱」四条点评。看懂正解不等于能写对。' })
    } else {
      out.push({ level: 'info', title: '已练讲 ' + st.drills + ' 遍' + (st.avg == null ? '' : '，平均 ' + st.avg + ' 分'), body: '覆盖 ' + st.subjects + ' 类错误模式。每一遍都记了当时的浓度与提示词，进步页可以回头对照。' })
    }
    var zero = cases.filter(function (c) { return !drills.some(function (d) { return d.caseId === c.id }) })
    if (zero.length) {
      out.push({ level: 'warn', title: '还有 ' + zero.length + ' 个案例从没练过', body: '最旧的一个是「' + zero[zero.length - 1].title + '」。错题存着不复述，下次照样在同一个坑里丢分。' })
    }
    var wd = weakDimOf(drills)
    if (wd) {
      var rate = Math.round(wd.no / wd.total * 100)
      out.push({
        level: rate >= 60 ? 'warn' : 'info',
        title: '最常失守的一环：' + wd.k + ' ' + wd.label + '（' + rate + '% 不达标）',
        body: '共 ' + wd.total + ' 次点评里有 ' + wd.no + ' 次这条没过。下一步别急着刷新题，先把这一类反复练到条件反射——这正是武老师说的「抓核心条件」。'
      })
    }
    var best = null
    cases.forEach(function (c) {
      var t = trendOf(drills, c.id)
      if (t.length >= 2) {
        var delta = t[t.length - 1].score - t[0].score
        if (!best || delta > best.delta) best = { c: c, delta: delta, t: t }
      }
    })
    if (best && best.delta > 0) {
      out.push({ level: 'good', title: '进步最大：「' + best.c.title + '」+' + best.delta + ' 分', body: '从 ' + best.t[0].score + ' 分到 ' + best.t[best.t.length - 1].score + ' 分（共练 ' + best.t.length + ' 次）。规范是可以练出来的。' })
    }
    return out.slice(0, 5)
  }

  /* ══════════════ 6. 样式 ══════════════ */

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
    '.' + NS + 'card{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--glass-bg)}',
    '.' + NS + 'card h4{margin:0 0 10px;font-size:13.5px;display:flex;align-items:center;gap:7px}',
    '.' + NS + 'card-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap}',
    '.' + NS + 'card-hd h4{margin:0}',
    '.' + NS + 'grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
    '.' + NS + 'flow{display:flex;gap:8px;flex-wrap:wrap}',
    '.' + NS + 'flow span{flex:1;min-width:120px;border:1px solid var(--line);border-radius:10px;padding:10px 11px;font-size:12px;line-height:1.6}',
    '.' + NS + 'flow b{display:block;color:var(--accent-text);font-size:12px;margin-bottom:3px}',
    '.' + NS + 'odp-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}',
    '.' + NS + 'odp{border:1px solid var(--line);border-radius:10px;padding:11px 12px;background:var(--glass-bg)}',
    '.' + NS + 'odp b{display:block;font-size:12.5px;margin-bottom:4px}',
    '.' + NS + 'odp small{display:block;font-size:10.5px;color:var(--accent-text);margin-bottom:6px}',
    '.' + NS + 'odp p{margin:0 0 6px;font-size:11.5px;line-height:1.7;color:var(--text-secondary)}',
    '.' + NS + 'odp em{font-style:normal;font-size:11px;color:var(--text-secondary);display:block;border-left:2px solid var(--line);padding-left:7px;margin-top:5px;line-height:1.6}',
    '.' + NS + 'bad{color:var(--danger,#d9534f);font-family:monospace}',
    '.' + NS + 'goodx{color:var(--ok,#2e9e5b);font-family:monospace}',
    '.' + NS + 'bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}',
    '.' + NS + 'inp{border:1px solid var(--line);border-radius:8px;padding:7px 10px;background:var(--bg-muted,transparent);color:var(--text-primary);font-size:12px;font-family:inherit;box-sizing:border-box}',
    '.' + NS + 'inp:focus{outline:none;border-color:var(--accent-text)}',
    '.' + NS + 'ta{width:100%;min-height:110px;resize:vertical;line-height:1.75}',
    '.' + NS + 'btn{border:1px solid var(--line);background:var(--glass-bg);color:var(--text-primary);border-radius:8px;padding:6px 12px;font-size:11.5px;cursor:pointer;transition:.15s}',
    '.' + NS + 'btn:hover{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'btn:disabled{opacity:.45;cursor:not-allowed}',
    '.' + NS + 'btn.pri{background:var(--accent-text);border-color:var(--accent-text);color:var(--btn-text,#fff)}',
    '.' + NS + 'btn.danger{color:var(--danger,#d9534f);border-color:var(--danger,#d9534f)}',
    '.' + NS + 'btn.sm{padding:3px 9px;font-size:11px}',
    '.' + NS + 'tag{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:10px;color:var(--text-secondary)}',
    '.' + NS + 'tag.acc{border-color:var(--accent-text);color:var(--accent-text)}',
    '.' + NS + 'tag.ok{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
    '.' + NS + 'tag.warn{border-color:var(--danger,#d9534f);color:var(--danger,#d9534f)}',
    '.' + NS + 'list{display:flex;flex-direction:column;gap:7px}',
    '.' + NS + 'row{border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--glass-bg);display:flex;gap:9px;align-items:flex-start}',
    '.' + NS + 'row.sel{border-color:var(--accent-text);box-shadow:0 0 0 1px var(--accent-text) inset}',
    '.' + NS + 'row-main{flex:1;min-width:0}',
    '.' + NS + 'row-t{font-size:12.5px;line-height:1.6;font-weight:600;word-break:break-word}',
    '.' + NS + 'row-b{font-size:11.5px;line-height:1.6;color:var(--text-secondary);margin-top:3px;white-space:pre-wrap;word-break:break-word;max-height:44px;overflow:hidden}',
    '.' + NS + 'row-m{display:flex;gap:5px;align-items:center;margin-top:5px;flex-wrap:wrap}',
    '.' + NS + 'note{display:flex;gap:9px;padding:9px 11px;border-radius:10px;margin-bottom:8px;border-left:3px solid var(--line);background:var(--glass-bg);font-size:12px;line-height:1.7}',
    '.' + NS + 'note.warn{border-left-color:var(--danger,#d9534f)}',
    '.' + NS + 'note.good{border-left-color:var(--ok,#2e9e5b)}',
    '.' + NS + 'note.info{border-left-color:var(--blue,#3b82f6)}',
    '.' + NS + 'note b{display:block;font-size:12.5px;margin-bottom:2px}',
    '.' + NS + 'empty{color:var(--text-secondary);font-size:12px;line-height:1.85;padding:16px 8px;text-align:center}',
    '.' + NS + 'table{width:100%;border-collapse:collapse;font-size:12px}',
    '.' + NS + 'table th{text-align:left;color:var(--text-secondary);font-weight:500;padding:7px 8px;border-bottom:1px solid var(--line);font-size:11px}',
    '.' + NS + 'table td{padding:7px 8px;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'table tr:last-child td{border-bottom:0}',
    '.' + NS + 'field{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px dashed var(--line);font-size:12px}',
    '.' + NS + 'field:last-child{border-bottom:0}',
    '.' + NS + 'field label{color:var(--text-secondary)}',
    '.' + NS + 'meter{height:7px;border-radius:99px;background:var(--line);overflow:hidden;margin:7px 0 2px}',
    '.' + NS + 'meter i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,var(--blue,#3b82f6),var(--accent-text));transition:width .25s}',
    '.' + NS + 'quote{padding:6px 0;font-size:11.8px;line-height:1.7;color:var(--text-secondary)}',
    '.' + NS + 'quote:before{content:"· ";color:var(--accent-text)}',
    '.' + NS + 'ex{border:1px solid var(--line);border-radius:11px;padding:12px 14px;background:var(--glass-bg);margin-bottom:10px}',
    '.' + NS + 'ex-hd{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}',
    '.' + NS + 'ex-hd b{font-size:13px}',
    '.' + NS + 'q{font-size:12px;background:var(--bg-muted,var(--glass-bg));border-radius:8px;padding:8px 10px;margin-bottom:8px;line-height:1.7}',
    '.' + NS + 'turn{font-size:12px;line-height:1.75;padding:5px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'turn:last-child{border-bottom:0}',
    '.' + NS + 'turn u{text-decoration:none;font-weight:600;color:var(--accent-text);margin-right:4px}',
    '.' + NS + 'turn.st u{color:var(--blue,#3b82f6)}',
    '.' + NS + 'point{font-size:11.5px;line-height:1.7;color:var(--text-secondary);background:var(--bg-muted,var(--glass-bg));border-radius:8px;padding:8px 10px;margin-top:8px}',
    '.' + NS + 'acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:9px}',
    '.' + NS + 'trend{display:flex;align-items:flex-end;gap:3px;height:56px;padding:4px 0}',
    '.' + NS + 'trend i{display:block;width:9px;border-radius:3px 3px 0 0;background:linear-gradient(180deg,var(--accent-text),var(--blue,#3b82f6));opacity:.85}',
    '.' + NS + 'score{font-weight:700;font-size:15px}',
    '.' + NS + 'score.hi{color:var(--ok,#2e9e5b)}',
    '.' + NS + 'score.mid{color:var(--warn,#c98a1b)}',
    '.' + NS + 'score.lo{color:var(--danger,#d9534f)}',
    '.' + NS + 'dim{display:flex;gap:7px;align-items:flex-start;font-size:11.8px;line-height:1.7;padding:5px 0;border-bottom:1px dashed var(--line)}',
    '.' + NS + 'dim:last-child{border-bottom:0}',
    '.' + NS + 'dot{flex:none;width:8px;height:8px;border-radius:50%;margin-top:6px;background:var(--line)}',
    '.' + NS + 'dot.ok{background:var(--ok,#2e9e5b)}',
    '.' + NS + 'dot.no{background:var(--danger,#d9534f)}',
    '.' + NS + 'ic{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '.' + NS + 'panel{display:flex;flex-direction:column;gap:7px;font-size:12px}',
    '.' + NS + 'top{display:flex;justify-content:space-between;align-items:center;gap:6px}',
    '.' + NS + 'pill{border-radius:999px;padding:3px 9px;border:1px solid var(--line);font-size:11px;color:var(--text-secondary)}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}.' + NS + 'grid2,.' + NS + 'odp-grid{grid-template-columns:1fr}}',
    'html[data-theme="night"] .' + NS + 'odp em{border-left-color:#4a5568}',
  ].join(NL())
  function style(ctx) { try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { } }

  /* ══════════════ 7. 视图：概览 ══════════════ */

  function scoreClass(s) { return s == null ? '' : (s >= 80 ? 'hi' : (s >= 60 ? 'mid' : 'lo')) }
  function scoreText(s) { return s == null ? '—' : String(Math.round(s)) }

  function viewOverview(ctx, S) {
    var st = overallStats(S.cases, S.drills)
    var wd = weakDimOf(S.drills)
    var out = []
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpGear', '严') + ' 武忠祥·严谨避坑工作台</h3>'
      + '<p>这里不是说明页。把栽过的题按错误模式归档，再按「先写条件、一步不跳」的方式自己讲一遍，'
      + 'AI 按「条件 / 步骤 / 符号与定义域 / 经典陷阱」四条挑毛病。当前浓度：<b>' + esc(S.lv) + '</b>。</p></div>')

    out.push('<div class="' + NS + 'kpis">')
    ;[['案例', String(st.cases), '个'], ['练讲', String(st.drills), '遍'],
      ['平均分', scoreText(st.avg), st.scored + ' 次有评分'],
      ['最弱一环', wd ? wd.k : '—', wd ? Math.round(wd.no / wd.total * 100) + '% 不达标' : '样本不足']].forEach(function (x) {
      out.push('<div class="' + NS + 'kpi"><b>' + esc(x[1]) + '</b><span>' + esc(x[0]) + ' · ' + esc(x[2]) + '</span></div>')
    })
    out.push('</div>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '法') + ' 五步授课流程</h4><div class="' + NS + 'flow">'
      + METHOD_CARDS.map(function (c) { return '<span><b>' + c.k + '. ' + esc(c.t) + '</b>' + esc(flat(c.body).slice(0, 36)) + '…</span>' }).join('')
      + '</div><div class="' + NS + 'acts"><button class="' + NS + 'btn" data-act="tab" data-v="persona">看完整方法论与试跑</button>'
      + '<button class="' + NS + 'btn pri" data-act="tab" data-v="drill">去练讲</button></div></section>')

    out.push('<div class="' + NS + 'grid2">')
    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '判') + ' 从你的记录里读出的判断</h4>'
      + S.insights.map(function (x) {
        return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>' + esc(x.body) + '</div></div>'
      }).join('') + '</section>')

    var recent = S.drills.slice(0, 4)
    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '记') + ' 最近练讲</h4>'
      + (recent.length ? '<div class="' + NS + 'list">' + recent.map(function (d) {
        var c = findCase(S.cases, d.caseId)
        return '<div class="' + NS + 'row"><div class="' + NS + 'row-main">'
          + '<div class="' + NS + 'row-t">' + esc(c ? c.title : '（案例已删除）') + '</div>'
          + '<div class="' + NS + 'row-m"><span class="' + NS + 'tag">' + esc(timeText(d.at)) + '</span>'
          + (d.reviewed ? '<span class="' + NS + 'tag ok">' + scoreText(d.aiReview.score) + ' 分</span>' : '<span class="' + NS + 'tag">未点评</span>')
          + (c ? '<span class="' + NS + 'tag acc">' + esc(c.subject) + '</span>' : '')
          + '</div></div>'
          + (c ? '<button class="' + NS + 'btn sm" data-act="drill-open" data-id="' + esc(c.id) + '">回看</button>' : '')
          + '</div>'
      }).join('') + '</div>'
        : '<div class="' + NS + 'empty">还没有练讲过。选一个案例，把条件先写出来，再一步步推。</div>')
      + '</section>')
    out.push('</div>')

    if (S.cfg.showQuotes) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '句') + ' 今日金句</h4>'
        + '<div class="' + NS + 'quote">' + esc(S.golden) + '</div></section>')
    }
    return out.join('')
  }

  /* ══════════════ 8. 视图：案例库 ══════════════ */

  function filteredCases(S) {
    var q = flat(S.caseQ).toLowerCase()
    var list = S.cases.filter(function (c) {
      if (S.caseFocus !== '全部' && c.focus !== S.caseFocus) return false
      if (S.caseSubject !== '全部' && c.subject !== S.caseSubject) return false
      if (!q) return true
      return (c.title + ' ' + c.stem + ' ' + c.personaNote).toLowerCase().indexOf(q) >= 0
    })
    if (S.caseSort === 'created') list.sort(function (a, b) { return b.createdAt - a.createdAt })
    else if (S.caseSort === 'title') list.sort(function (a, b) { return a.title.localeCompare(b.title) })
    else if (S.caseSort === 'used') list.sort(function (a, b) { return b.usedN - a.usedN })
    else list.sort(function (a, b) { return b.updatedAt - a.updatedAt })
    return list
  }

  function caseRowHTML(c, S) {
    var on = !!S.selCase[c.id]
    var drills = S.drills.filter(function (d) { return d.caseId === c.id }).length
    return '<div class="' + NS + 'row' + (on ? ' sel' : '') + '">'
      + '<input type="checkbox" data-act="case-sel" data-id="' + esc(c.id) + '"' + (on ? ' checked' : '')
      + ' style="margin-top:3px;cursor:pointer" aria-label="选择这个案例">'
      + '<div class="' + NS + 'row-main">'
      + '<div class="' + NS + 'row-t">' + esc(trunc(c.title, 70)) + '</div>'
      + '<div class="' + NS + 'row-b">' + esc(trunc(c.stem, 110) || '（还没有写题面）') + '</div>'
      + '<div class="' + NS + 'row-m">'
      + '<span class="' + NS + 'tag acc">' + esc(c.subject) + '</span>'
      + '<span class="' + NS + 'tag">' + esc(c.focus) + '</span>'
      + (drills ? '<span class="' + NS + 'tag ok">练过 ' + drills + ' 次</span>' : '<span class="' + NS + 'tag warn">未练</span>')
      + '</div></div>'
      + '<div style="display:flex;flex-direction:column;gap:4px">'
      + '<button class="' + NS + 'btn sm pri" data-act="drill-open" data-id="' + esc(c.id) + '">练讲</button>'
      + '<button class="' + NS + 'btn sm" data-act="case-edit" data-id="' + esc(c.id) + '">编辑</button>'
      + '<button class="' + NS + 'btn sm danger" data-act="case-del" data-id="' + esc(c.id) + '">删除</button>'
      + '</div></div>'
  }

  function caseListHTML(ctx, S) {
    var list = filteredCases(S)
    var out = []
    if (!S.cases.length) {
      out.push('<div class="' + NS + 'empty"><b>案例库还是空的。</b><br>'
        + '两种开始：① 点上面「新建案例」，把一道反复错的题抄进来，并选对它的错误模式；'
        + '② 去「人格与试跑」问教练一段，觉得讲得好就点「存为案例」。</div>')
      return out.join('')
    }
    if (!list.length) {
      out.push('<div class="' + NS + 'empty">这个筛选下没有案例。换个关键词，或把筛选切回「全部」。</div>')
      return out.join('')
    }
    out.push('<div class="' + NS + 'list">')
    list.slice(0, 80).forEach(function (c) { out.push(caseRowHTML(c, S)) })
    out.push('</div>')
    if (list.length > 80) out.push('<p class="' + NS + 'empty" style="font-size:11px">仅列前 80 条，用搜索缩小范围。</p>')
    return out.join('')
  }

  function viewCases(ctx, S) {
    var selN = Object.keys(S.selCase).length
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpGear', '例') + ' 教学案例库（按错误模式归档）</h4>'
      + '<button class="' + NS + 'btn pri" data-act="case-new">+ 新建案例</button></div>')
    out.push('<div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="case-q" placeholder="搜标题 / 题面 / 备注" value="' + esc(S.caseQ) + '" style="flex:1;min-width:180px">'
      + '<select class="' + NS + 'inp" data-act="case-focus">'
      + ['全部'].concat(FOCI).map(function (f) {
        return '<option value="' + esc(f) + '"' + (S.caseFocus === f ? ' selected' : '') + '>' + (f === '全部' ? '全部侧重' : f) + '</option>'
      }).join('') + '</select>'
      + '<select class="' + NS + 'inp" data-act="case-subject">'
      + ['全部'].concat(SUBJECTS).map(function (s) {
        return '<option value="' + esc(s) + '"' + (S.caseSubject === s ? ' selected' : '') + '>' + (s === '全部' ? '全部错误模式' : s) + '</option>'
      }).join('') + '</select>'
      + '<select class="' + NS + 'inp" data-act="case-sort">'
      + [['updated', '最近修改'], ['created', '最新创建'], ['used', '练得最多'], ['title', '按标题']].map(function (x) {
        return '<option value="' + x[0] + '"' + (S.caseSort === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'
      }).join('') + '</select>'
      + '</div>')
    if (selN > 0) {
      out.push('<div class="' + NS + 'note info" style="margin:0 0 10px"><div><b>已选 ' + selN + ' 个案例</b>'
        + '<span class="' + NS + 'acts" style="margin-top:6px">'
        + '<button class="' + NS + 'btn sm danger" data-act="case-batch-del">删除选中</button>'
        + '<button class="' + NS + 'btn sm" data-act="case-sel-clear">取消选择</button>'
        + '</span></div></div>')
    }
    out.push('<div data-region="caselist">' + caseListHTML(ctx, S) + '</div>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 9. 视图：案例编辑 ══════════════ */

  function viewCaseEdit(ctx, S) {
    var d = S.caseDraft || { title: '', stem: '', subject: '未分类', focus: '陷阱', personaNote: '', id: '' }
    var isNew = !d.id
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpGear', '编') + ' ' + (isNew ? '新建案例' : '编辑案例') + '</h4>'
      + '<span class="' + NS + 'tag">草稿自动保存</span></div>')
    out.push('<div style="margin-top:6px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">标题（一句话说清这题栽在哪）</div>'
      + '<input class="' + NS + 'inp" data-act="cd-title" value="' + esc(d.title) + '" placeholder="如：加减里直接换等价无穷小" style="width:100%"></div>')
    out.push('<div class="' + NS + 'bar" style="margin-top:10px">'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">错误模式</label>'
      + '<select class="' + NS + 'inp" data-act="cd-subject">'
      + SUBJECTS.map(function (s) { return '<option value="' + esc(s) + '"' + (d.subject === s ? ' selected' : '') + '>' + esc(s) + '</option>' }).join('')
      + '</select>'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">重点练</label>'
      + '<select class="' + NS + 'inp" data-act="cd-focus">'
      + FOCI.map(function (f) { return '<option value="' + esc(f) + '"' + (d.focus === f ? ' selected' : '') + '>' + f + '</option>' }).join('')
      + '</select></div>')
    out.push('<div style="margin-top:10px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;display:flex;justify-content:space-between">'
      + '<span>题面（原文抄进来，含条件）</span><span>' + String(d.stem || '').length + ' / ' + STEM_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="cd-stem" style="min-height:150px" placeholder="把题目连同条件完整抄下来。练讲时要先对着它把条件一条条摆出来。">'
      + esc(d.stem) + '</textarea></div>')
    out.push('<div style="margin-top:10px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">人格备注（武老师会怎么拆这题 / 你上次错在第几步）</div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="cd-note" style="min-height:80px" placeholder="如：我上次直接把差拆开换等价无穷小，主部被减没了；正确做法是先提 tan x。">'
      + esc(d.personaNote) + '</textarea></div>')
    out.push('<div class="' + NS + 'bar" style="margin-top:12px">'
      + '<button class="' + NS + 'btn pri" data-act="case-save">' + (isNew ? '保存并返回' : '保存') + '</button>'
      + '<button class="' + NS + 'btn" data-act="case-save-drill">保存并去练讲</button>'
      + '<button class="' + NS + 'btn" data-act="case-cancel">取消</button>'
      + (isNew ? '' : '<button class="' + NS + 'btn danger" data-act="case-del-here">删除这个案例</button>')
      + '</div>')
    out.push('<p class="' + NS + 'empty" style="text-align:left;padding:8px 0 0;font-size:11px">'
      + '错误模式选对了，进步页才能告诉你"我是在条件上反复丢分，还是在符号上"。选错就是给自己埋假数据。</p>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 10. 视图：练讲台 ══════════════ */

  function reviewDimsOf() {
    return [
      { k: '①', label: '条件写全', hint: '有没有先把定理/公式的适用条件与定义域摆出来，前提是否满足' },
      { k: '②', label: '步骤不跳', hint: '关键代数变形有没有写出依据，有没有用「显然」糊过去' },
      { k: '③', label: '符号规范', hint: '正负号、下标、上下限、+C 有没有写对' },
      { k: '④', label: '躲开陷阱', hint: '有没有踩这类错误模式的经典坑（加减换等价无穷小、换元不换限等）' }
    ]
  }

  function drillHistoryHTML(ctx, S, caseId) {
    var own = drillsOfCase(S.drills, caseId).slice().reverse()
    if (!own.length) return '<div class="' + NS + 'empty">这个案例还没练过。写下你的讲法，点「让 AI 按四条点评」。</div>'
    var t = trendOf(S.drills, caseId)
    var out = []
    if (t.length) {
      out.push('<div class="' + NS + 'trend" aria-label="分数趋势">' + t.map(function (p) {
        return '<i style="height:' + Math.max(6, Math.round(p.score * 0.5)) + 'px" title="' + esc(timeText(p.at) + ' · ' + p.score + ' 分') + '"></i>'
      }).join('') + '</div>')
      out.push('<p style="font-size:11px;color:var(--text-secondary);margin:0 0 8px">'
        + '共 ' + t.length + ' 次评分，从 ' + t[0].score + ' 分 → ' + t[t.length - 1].score + ' 分'
        + (t.length > 1 ? '（' + (t[t.length - 1].score - t[0].score >= 0 ? '+' : '') + (t[t.length - 1].score - t[0].score) + '）' : '')
        + '。悬停柱子看是哪一次。</p>')
    }
    out.push('<div class="' + NS + 'list">')
    own.forEach(function (d, idx) {
      var n = own.length - idx
      out.push('<div class="' + NS + 'row"><div class="' + NS + 'row-main">'
        + '<div class="' + NS + 'row-m"><span class="' + NS + 'tag acc">第 ' + n + ' 遍</span>'
        + '<span class="' + NS + 'tag">' + esc(timeText(d.at)) + '</span>'
        + (d.reviewed ? '<span class="' + NS + 'tag ok">' + scoreText(d.aiReview.score) + ' 分</span>' : '<span class="' + NS + 'tag warn">未点评</span>')
        + (d.personaSnapshot ? '<span class="' + NS + 'tag">' + esc(d.personaSnapshot.intensity) + '</span>' : '')
        + '</div>'
        + '<div class="' + NS + 'row-b" style="max-height:none">' + esc(trunc(d.myExplain, 160)) + '</div>'
        + (d.reviewed && d.aiReview.gaps.length ? '<div class="' + NS + 'row-m" style="color:var(--text-secondary);font-size:11px">缺：' + esc(trunc(d.aiReview.gaps.join('；'), 90)) + '</div>' : '')
        + '</div><button class="' + NS + 'btn sm danger" data-act="drill-del" data-id="' + esc(d.id) + '">删</button></div>')
    })
    out.push('</div>')
    return out.join('')
  }

  function viewDrill(ctx, S) {
    if (!S.drillCaseId) {
      var out0 = []
      out0.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '练') + ' 选一个案例，开始练讲</h4>'
        + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
        + '按武老师的要求讲：第一句先说「这是哪类题、要用哪条定理、前提是否满足」，'
        + '然后一步不跳地推下去，最后归纳这类题的固定套路。讲完 AI 按四条挑毛病。</p>')
      if (!S.cases.length) {
        out0.push('<div class="' + NS + 'empty">还没有案例。先去「案例库」新建一个。</div>')
        out0.push('<div class="' + NS + 'acts"><button class="' + NS + 'btn pri" data-act="tab" data-v="cases">去案例库</button></div>')
      } else {
        out0.push('<div class="' + NS + 'list">' + S.cases.slice(0, 40).map(function (c) {
          var n = S.drills.filter(function (d) { return d.caseId === c.id }).length
          return '<div class="' + NS + 'row"><div class="' + NS + 'row-main">'
            + '<div class="' + NS + 'row-t">' + esc(trunc(c.title, 70)) + '</div>'
            + '<div class="' + NS + 'row-b">' + esc(trunc(c.stem, 90)) + '</div>'
            + '<div class="' + NS + 'row-m"><span class="' + NS + 'tag acc">' + esc(c.subject) + '</span>'
            + '<span class="' + NS + 'tag">' + esc(c.focus) + '</span>'
            + (n ? '<span class="' + NS + 'tag ok">练过 ' + n + ' 次</span>' : '') + '</div></div>'
            + '<button class="' + NS + 'btn sm pri" data-act="drill-open" data-id="' + esc(c.id) + '">开讲</button></div>'
        }).join('') + '</div>')
      }
      out0.push('</section>')
      return out0.join('')
    }

    var c = findCase(S.cases, S.drillCaseId)
    if (!c) { S.drillCaseId = ''; return '<section class="' + NS + 'card"><div class="' + NS + 'empty">这个案例已被删除，请重新选一个。</div></section>' }
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpGear', '讲') + ' ' + esc(trunc(c.title, 60)) + '</h4>'
      + '<button class="' + NS + 'btn sm" data-act="drill-back">换一个案例</button></div>')
    out.push('<div class="' + NS + 'q" style="white-space:pre-wrap">' + esc(c.stem || '（没有写题面）') + '</div>')
    out.push('<div class="' + NS + 'row-m" style="margin-bottom:10px"><span class="' + NS + 'tag acc">' + esc(c.subject) + '</span>'
      + '<span class="' + NS + 'tag">重点练：' + esc(c.focus) + '</span></div>')
    if (c.personaNote) out.push('<div class="' + NS + 'point">人格备注：' + esc(c.personaNote) + '</div>')

    out.push('<div style="margin-top:12px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;display:flex;justify-content:space-between">'
      + '<span>你的讲法（先说条件，再一步不跳地推）</span><span>' + String(S.drillText || '').length + ' / ' + EXPLAIN_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="drill-text" style="min-height:180px" placeholder="第一步：这是 0/0 型极限，我打算用等价无穷小，前提是它只对乘除成立……第二步：先把差化成积……第三步：代入得……最后归纳：这类题固定两步。">'
      + esc(S.drillText || '') + '</textarea></div>')

    out.push('<div class="' + NS + 'acts">'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="drill-review"' + (S.revBusy ? ' disabled' : '') + '>' + (S.revBusy ? 'AI 正在按四条点评…' : '让 AI 按四条点评并记录') + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">AI 点评需先配置 AI</button>')
      + '<button class="' + NS + 'btn" data-act="drill-save-only"' + (S.revBusy ? ' disabled' : '') + '>只记录，不点评</button>'
      + '<button class="' + NS + 'btn" data-act="drill-clear-text">清空重写</button>'
      + '</div>')
    out.push('<p class="' + NS + 'empty" style="text-align:left;padding:6px 0 0;font-size:11px">'
      + 'AI 不可用时不会假装点评过 —— 「只记录，不点评」会把这一遍原样入库，标成「未点评」，分数不计入趋势。</p>')
    if (S.drillErr) out.push('<div class="' + NS + 'note warn" style="margin-top:8px"><div><b>没能点评</b>' + esc(S.drillErr) + '</div></div>')
    out.push('</section>')

    var last = drillsOfCase(S.drills, c.id).slice(-1)[0]
    if (last && last.reviewed) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '评') + ' 上一次点评（' + esc(timeText(last.at)) + '）</h4>')
      out.push('<div class="' + NS + 'row-m" style="margin-bottom:8px"><span class="' + NS + 'score ' + scoreClass(last.aiReview.score) + '">' + scoreText(last.aiReview.score) + '</span>'
        + '<span style="font-size:11.5px;color:var(--text-secondary)">/ 100</span>'
        + (last.personaSnapshot ? '<span class="' + NS + 'tag acc">当时浓度 ' + esc(last.personaSnapshot.intensity) + '</span>' : '') + '</div>')
      if (last.aiReview.dims.length) {
        out.push('<div>' + last.aiReview.dims.map(function (d) {
          return '<div class="' + NS + 'dim"><span class="' + NS + 'dot ' + (d.ok ? 'ok' : 'no') + '"></span>'
            + '<div><b>' + esc(d.k) + ' ' + esc(d.label) + '</b>' + esc(d.note || (d.ok ? '达标' : '这一条没过')) + '</div></div>'
        }).join('') + '</div>')
      }
      if (last.aiReview.gaps.length) {
        out.push('<div class="' + NS + 'note warn" style="margin-top:10px"><div><b>缺什么</b>'
          + last.aiReview.gaps.map(esc).join('<br>') + '</div></div>')
      }
      if (last.aiReview.better) {
        out.push('<div class="' + NS + 'note good"><div><b>更好怎么讲</b><div style="white-space:pre-wrap;margin-top:4px">' + esc(last.aiReview.better) + '</div></div></div>')
      }
      out.push('</section>')
    }

    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '史') + ' 这个案例的练讲记录</h4>'
      + drillHistoryHTML(ctx, S, c.id) + '</section>')
    return out.join('')
  }

  /* ══════════════ 11. 视图：进步 ══════════════ */

  function viewProgress(ctx, S) {
    var rows = casesWithDrillCount(S.cases, S.drills)
    var st = overallStats(S.cases, S.drills)
    var wd = weakDimOf(S.drills)
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '势') + ' 同一案例的多次练讲，分数在怎么走</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
      + '一次讲不好不代表什么，看的是同一条案例反复讲之后那条线。只统计「有 AI 评分」的那几遍。</p>')
    if (!st.drills) {
      out.push('<div class="' + NS + 'empty">还没有练讲记录。去练讲台讲一遍，这里才开始有东西可看。</div>')
    } else {
      out.push('<table class="' + NS + 'table"><thead><tr><th>案例</th><th>错误模式</th><th>练讲</th><th>首分</th><th>最近</th><th>均分</th><th>走势</th></tr></thead><tbody>')
      rows.filter(function (r) { return r.n > 0 }).sort(function (a, b) { return b.n - a.n }).forEach(function (r) {
        var t = trendOf(S.drills, r.c.id)
        out.push('<tr><td>' + esc(trunc(r.c.title, 26)) + '</td><td>' + esc(r.c.subject) + '</td>'
          + '<td>' + r.n + '</td><td>' + scoreText(r.first) + '</td><td>' + scoreText(r.last) + '</td><td>' + scoreText(r.avg) + '</td>'
          + '<td><div class="' + NS + 'trend" style="height:26px;padding:0">' + t.map(function (p) {
            return '<i style="height:' + Math.max(4, Math.round(p.score * 0.24)) + 'px"></i>'
          }).join('') + '</div></td></tr>')
      })
      out.push('</tbody></table>')
    }
    out.push('</section>')

    if (wd) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '弱') + ' 四条标准里，你最常失守哪一条</h4>'
        + '<div class="' + NS + 'note ' + (wd.no / wd.total >= 0.6 ? 'warn' : 'info') + '"><div><b>' + esc(wd.k) + ' ' + esc(wd.label)
        + '：' + Math.round(wd.no / wd.total * 100) + '% 不达标</b>共 ' + wd.total + ' 次点评里有 ' + wd.no + ' 次没过。'
        + '这是你接下来最该练的一环 —— 不是多做新题，而是把这一类讲到条件反射。</div></div>'
        + '<p style="font-size:11.5px;line-height:1.8;color:var(--text-secondary);margin:8px 0 0">'
        + '统计只取有 AI 评分的练讲；自查「只记录不点评」的不计入，避免自己给自己刷数据。</p></section>')
    }

    if (S.snaps.length) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '照') + ' 人格快照（' + S.snaps.length + ' 份，最近 8 份）</h4>'
        + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 8px">'
        + '每次练讲都会记下当时的浓度与提示词原文。如果同一案例换了浓度后分数掉下来，多半是档位不合适，不是你的问题。</p>'
        + '<table class="' + NS + 'table"><thead><tr><th>时间</th><th>浓度</th><th>提示词长度</th></tr></thead><tbody>'
        + S.snaps.slice(0, 8).map(function (s) {
          return '<tr><td>' + esc(timeText(s.at)) + '</td><td>' + esc(s.intensity) + '</td><td>' + s.promptText.length + ' 字</td></tr>'
        }).join('') + '</tbody></table></section>')
    }
    return out.join('')
  }

  /* ══════════════ 12. 视图：人格与方法（含试跑） ══════════════ */

  function viewPersona(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpGear', '人') + ' 人格浓度（api.config 契约项）</h4>'
      + '<span style="display:flex;gap:5px">' + LEVELS.map(function (v) {
        return '<button class="' + NS + 'btn sm' + (v === S.lv ? ' pri' : '') + '" data-act="level" data-v="' + v + '">' + v + '</button>'
      }).join('') + '</span></div>'
      + '<div class="' + NS + 'meter"><i style="width:' + (INTENSITY.filter(function (x) { return x.k === S.lv })[0] || INTENSITY[1]).meter + '%"></i></div>'
      + '<p style="font-size:11.5px;line-height:1.8;color:var(--text-secondary);margin:8px 0 0">'
      + '这一项就是注册时 config 里的 intensity；切档会写入 ctx.config 与插件配置，promptAugment 里的 wzExtra() 立即生效，并记一份人格快照。</p></section>')

    var r = S.trial
    out.push('<section class="' + NS + 'card"><h4>' + I('cpChat', '试') + ' 人格试跑（真调一次教练）</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
      + '下面这段话会带上**当前生效的人格提示词**（直接取 promptAugment 的 build 结果，不另抄一份），交给 AI 答一次。'
      + '觉得讲得好，可以一键存成案例。</p>')
    if (!aiReady(ctx)) {
      out.push('<div class="' + NS + 'note info"><div><b>这个视图需要 AI</b>案例库、方法卡、练讲记录全部本地可用；试跑要把提示词真跑一遍，所以需要 AI。</div></div>')
    }
    out.push('<div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="trial-q" placeholder="想问教练的话，如「这道极限我第一步就卡住了」" value="' + esc(S.trialQ || '') + '" style="flex:1;min-width:220px">'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="ai-trial">' + (S.trialBusy ? '生成中…' : '试一下') + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">需先配置 AI</button>')
      + '</div>')
    if (S.trialErr) out.push('<div class="' + NS + 'note warn"><div><b>没能试跑</b>' + esc(S.trialErr) + '</div></div>')
    if (r) {
      out.push('<div class="' + NS + 'note info"><div><b>我问：</b>' + esc(r.q) + '</div></div>')
      out.push('<div class="' + NS + 'card" style="background:var(--bg-muted,var(--glass-bg))">'
        + '<div style="white-space:pre-wrap;font-size:12.5px;line-height:1.85">' + esc(r.out) + '</div></div>')
      out.push('<div class="' + NS + 'acts">'
        + '<button class="' + NS + 'btn pri" data-act="trial-to-case">存为案例</button>'
        + '<span style="font-size:11px;color:var(--text-secondary);align-self:center">生成于 ' + esc(new Date(r.at).toLocaleString()) + '</span>'
        + '</div>')
    }
    out.push('</section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '法') + ' 五步方法论（对应 WZ_METHOD）</h4>'
      + '<div class="' + NS + 'odp-grid">' + METHOD_CARDS.map(function (c) {
        return '<div class="' + NS + 'odp"><b>' + c.k + '. ' + esc(c.t) + '</b>'
          + '<small>' + esc(c.sub) + '</small><p>' + esc(c.body) + '</p>'
          + '<em>' + esc(c.cue) + '</em><em>坑：' + esc(c.pit) + '</em></div>'
      }).join('') + '</div></section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '坑') + ' 典型错误模式库（' + ERROR_MODES.length + ' 条）</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
      + '按 重条件 / 跳步 / 符号错误 / 定义域遗漏 / 其他通病 分类 —— 案例库的「错误模式」就取自这里。'
      + '每条给「错误写法 → 正确写法 → 为什么零分 → 怎么破」。</p>'
      + ERROR_MODES.map(function (e) {
        return '<div class="' + NS + 'odp" style="margin-bottom:8px"><b>' + esc(e.t) + ' <span class="' + NS + 'tag">' + esc(e.cat) + '</span></b>'
          + '<p>错误：<span class="' + NS + 'bad">' + esc(e.bad) + '</span></p>'
          + '<p>正确：<span class="' + NS + 'goodx">' + esc(e.good) + '</span></p>'
          + '<p>' + esc(e.why) + '</p><em>破法：' + esc(e.fix) + '</em><em>口径：' + esc(e.say) + '</em></div>'
      }).join('') + '</section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '纳') + ' 题型归纳卡（' + TYPE_CARDS.length + ' 张）</h4>'
      + TYPE_CARDS.map(function (t, i) {
        return '<div class="' + NS + 'odp" style="margin-bottom:8px"><b>' + (i + 1) + '. ' + esc(t.t) + ' <span class="' + NS + 'tag">' + esc(t.n) + '</span></b>'
          + t.steps.map(function (s, j) { return '<p>' + (j + 1) + '）' + esc(s) + '</p>' }).join('')
          + '<em>关键：' + esc(t.key) + '</em></div>'
      }).join('') + '</section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '域') + ' 作用域与开关（与 promptAugment 一一对应）</h4>'
      + '<table class="' + NS + 'table"><thead><tr><th>ctx</th><th>场景</th><th>门控</th><th>build 组成</th><th>说明</th></tr></thead><tbody>'
      + SCOPES.map(function (s) {
        return '<tr><td>' + esc(s.ctx) + '</td><td>' + esc(s.name) + '</td><td>' + esc(s.gate) + '</td>'
          + '<td>' + esc(s.build) + '</td><td>' + esc(s.note) + '</td></tr>'
      }).join('') + '</tbody></table>'
      + '<p style="font-size:11.5px;line-height:1.8;color:var(--text-secondary);margin:8px 0 0">'
      + '苏格拉底模式若同时启用，它决定「这轮给不给答案、给多少」，本插件只决定「用什么口吻、按什么流程讲」。'
      + '冲突时以苏格拉底的教学流程条款为准 —— 这是原提示词里写死的仲裁规则，本插件不改它。</p></section>')

    if (S.cfg.showExamples) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '错') + ' 挖坑式纠错示例（' + DIG_EXAMPLES.length + ' 段，读一段不算练过）</h4>'
        + DIG_EXAMPLES.map(function (ex) {
          return '<div class="' + NS + 'ex"><div class="' + NS + 'ex-hd"><b>' + esc(ex.title) + '</b><span class="' + NS + 'tag">' + esc(ex.topic) + '</span></div>'
            + '<div class="' + NS + 'q">' + esc(ex.q) + '</div>'
            + ex.turns.map(function (t) {
              return '<div class="' + NS + 'turn' + (t[0] === '学生' ? ' st' : '') + '"><u>' + esc(t[0]) + '：</u>' + esc(t[1]) + '</div>'
            }).join('')
            + '<div class="' + NS + 'point">' + esc(ex.point) + '</div>'
            + '<div class="' + NS + 'acts"><button class="' + NS + 'btn sm" data-act="example-to-case" data-v="' + esc(ex.id) + '">存为案例</button></div>'
            + '</div>'
        }).join('') + '</section>')
    }
    return out.join('')
  }

  /* ══════════════ 13. 视图：导出与设置 ══════════════ */

  function viewData(ctx, S) {
    var st = overallStats(S.cases, S.drills)
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('cpGear', '存') + ' 数据</h4>'
      + '<div class="' + NS + 'field"><label>案例</label><span class="' + NS + 'tag">' + st.cases + ' / ' + MAX_CASES + '</span></div>'
      + '<div class="' + NS + 'field"><label>练讲记录</label><span class="' + NS + 'tag">' + st.drills + ' / ' + MAX_DRILLS + '</span></div>'
      + '<div class="' + NS + 'field"><label>人格快照</label><span class="' + NS + 'tag">' + S.snaps.length + ' / ' + MAX_SNAPS + '</span></div>'
      + '<p style="font-size:11.5px;line-height:1.8;color:var(--text-secondary);margin:10px 0 0">'
      + '案例与练讲存在本机插件数据（ctx.data），<b>不进 Store 主集合、不参与云同步</b>。'
      + '换设备不会自动带过去 —— 要迁移就导出 JSON，在新设备粘回来。</p>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="export-json">导出 JSON（可粘回）</button>'
      + '<button class="' + NS + 'btn" data-act="export-md">导出 Markdown 教学档案</button>'
      + '<button class="' + NS + 'btn danger" data-act="clear-all">清空全部</button>'
      + '</div></section>')

    out.push('<section class="' + NS + 'card"><h4>从备份恢复（JSON）</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 8px">'
      + '把「导出 JSON」得到的文件内容粘到下面，按 id 合并：同 id 覆盖，新 id 追加。这是唯一的回环通道。</p>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="imp-json" placeholder=\'{"schema":2,"cases":[...],"drills":[...]}\'>'
      + esc(S.impJson || '') + '</textarea>'
      + '<div class="' + NS + 'acts">'
      + '<button class="' + NS + 'btn pri" data-act="imp-json-do">解析并合并</button>'
      + '<span class="' + NS + 'tag" style="align-self:center">粘贴内容不会被自动清空，合并失败可以改</span>'
      + '</div>'
      + (S.impJsonMsg ? '<div class="' + NS + 'note ' + (S.impJsonOk ? 'good' : 'warn') + '"><div>' + esc(S.impJsonMsg) + '</div></div>' : '')
      + '</section>')

    out.push('<section class="' + NS + 'card"><h4>附加设置（仅 UI 层，不动 api.config）</h4>'
      + '<div class="' + NS + 'field"><label>显示常驻面板</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.showPanel ? ' pri' : '') + '" data-act="cfg" data-v="showPanel">' + (S.cfg.showPanel ? '显示' : '隐藏') + '</button></div>'
      + '<div class="' + NS + 'field"><label>概览页显示今日金句</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.showQuotes ? ' pri' : '') + '" data-act="cfg" data-v="showQuotes">' + (S.cfg.showQuotes ? '显示' : '隐藏') + '</button></div>'
      + '<div class="' + NS + 'field"><label>人格页显示纠错示例</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.showExamples ? ' pri' : '') + '" data-act="cfg" data-v="showExamples">' + (S.cfg.showExamples ? '显示' : '隐藏') + '</button></div>'
      + '<div class="' + NS + 'field"><label>练讲时自动记人格快照</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.autoSnap ? ' pri' : '') + '" data-act="cfg" data-v="autoSnap">' + (S.cfg.autoSnap ? '已开启' : '已关闭') + '</button></div>'
      + '</section>')
    out.push('<section class="' + NS + 'card"><h4>边界与隐私</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0">'
      + '本插件不上传任何内容；案例与练讲只存本机，最多 ' + MAX_CASES + ' 个案例、' + MAX_DRILLS + ' 条练讲。'
      + 'AI 点评只发你写的那段讲法与题面，不发其它案例。'
      + '人格口吻只加在「怎么讲」，数学结论保持绝对准确，原有输出格式 / JSON 字段 / 动作协议一律不变。</p></section>')
    return out.join('')
  }

  /* ══════════════ 14. 注册表 ══════════════ */

  var VIEWS = [
    { k: 'overview', t: '概览', f: viewOverview },
    { k: 'cases', t: '案例库', f: viewCases },
    { k: 'drill', t: '练讲台', f: viewDrill },
    { k: 'progress', t: '进步', f: viewProgress },
    { k: 'persona', t: '人格与方法', f: viewPersona },
    { k: 'data', t: '导出与设置', f: viewData },
    { k: 'case-edit', t: '编辑案例', f: viewCaseEdit, hide: true },
  ]

  /* ══════════════ 15. AI：人格提示词 / 点评 / 试跑 ══════════════ */

  function personaPrompt(scopeKey) {
    try {
      var A = (typeof api !== 'undefined' && api) ? api : null
      var list = (A && A.promptAugment) || []
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].ctx === scopeKey && typeof list[i].build === 'function') {
          return String(list[i].build() || '')
        }
      }
    } catch (e) { }
    return ''
  }

  function reviewSysPrompt() {
    var dims = reviewDimsOf()
    return personaPrompt('copilot.chat')
      + NL() + NL() + '【点评任务·只做点评，不要重新讲一遍整道题】'
      + '学生按武老师「先写条件、再一步不跳地推」的方式讲了一道题。你要像改卷子那样挑毛病，'
      + '语气保持武老师本色：严谨、平缓、点到痛处但不刻薄。只按四条评：'
      + dims.map(function (d) { return '（' + d.k + '）' + d.label + '：' + d.hint + '；' }).join('')
      + '只输出一个 JSON 对象，不要 markdown、不要代码块、不要多余的话：'
      + '{"score":0到100的整数,"dims":[{"k":"①","label":"条件写全","ok":true或false,"note":"一句话说清达标或差在哪"},'
      + '{"k":"②","label":"步骤不跳","ok":true或false,"note":"..."},{"k":"③","label":"符号规范","ok":true或false,"note":"..."},'
      + '{"k":"④","label":"躲开陷阱","ok":true或false,"note":"..."}],'
      + '"gaps":["缺什么，最多4条，每条一句话"],"better":"更好怎么讲，2-4句，可以直接照念"}'
      + '铁律：不许编造学生没写过的步骤来夸；讲错的地方必须点出来；score 必须与四条一致（四条都 ok 才可能 85 以上）。'
      + '如果学生只写了几句空话没有实质推导，score 给 40 以下并说明原因。'
  }

  function askReview(ctx, root, S) {
    var c = findCase(S.cases, S.drillCaseId)
    if (!c) { S.drillErr = '先选一个案例。'; render(root, ctx, S); return }
    var txt = String(S.drillText || '').trim()
    if (!txt) { S.drillErr = '先写下你的讲法 —— 哪怕只写第一句"这是哪类题、用什么定理"。'; render(root, ctx, S); return }
    if (!aiReady(ctx)) { S.drillErr = '还没配置 AI。可以点「只记录，不点评」先把这一遍存下来。'; render(root, ctx, S); return }
    if (S.revBusy) return
    var sys = reviewSysPrompt()
    if (!sys) { S.drillErr = '没取到人格提示词（promptAugment 里没有 copilot.chat 这一条）。'; render(root, ctx, S); return }
    S.revBusy = true; S.drillErr = ''
    render(root, ctx, S)
    var usr = '案例标题：' + c.title + NL() + '错误模式：' + c.subject + ' · 这一条重点练：' + c.focus + NL()
      + (c.personaNote ? '备注：' + c.personaNote + NL() : '')
      + NL() + '题目原文：' + NL() + (c.stem || '（无）') + NL() + NL()
      + '学生的讲法：' + NL() + txt
    var ret = null
    try {
      if (ctx.ai && typeof ctx.ai.json === 'function') ret = ctx.ai.json(sys, usr, { ctx: 'plugin.ai' })
      else if (ctx.ai && typeof ctx.ai.text === 'function') ret = ctx.ai.text(sys + NL() + '仅输出 JSON。', usr, { ctx: 'plugin.ai' })
      else { S.revBusy = false; S.drillErr = '当前 ctx.ai 没有可用的接口。'; render(root, ctx, S); return }
    } catch (e) {
      S.revBusy = false
      S.drillErr = 'AI 调用异常：' + String((e && e.message) || e).slice(0, 90)
      render(root, ctx, S)
      return
    }
    Promise.resolve(ret).then(function (r) {
      S.revBusy = false
      var obj = r
      if (typeof r === 'string') {
        var raw = r.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
        try { obj = JSON.parse(raw) } catch (e2) { obj = null }
      }
      var rv = normReview(obj)
      if (!rv) {
        S.drillErr = 'AI 这次没给出能解析的点评（可能格式乱了）。你的讲法还在，可以再点一次，或「只记录，不点评」。'
        render(root, ctx, S)
        return
      }
      saveDrill(ctx, S, c, rv)
      render(root, ctx, S)
    }).catch(function (e) {
      S.revBusy = false
      S.drillErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 90) + '。你的讲法还在，可以直接重试。'
      render(root, ctx, S)
    })
  }

  function askTrial(ctx, root, S) {
    if (!aiReady(ctx)) { S.trialErr = '还没配置 AI：去设置里填好后重试。'; render(root, ctx, S); return }
    var q = String(S.trialQ || '').trim()
    if (!q) { S.trialErr = '先写一句你想问教练的话。'; render(root, ctx, S); return }
    if (S.trialBusy) return
    var sys = personaPrompt('copilot.chat')
    if (!sys) { S.trialErr = '没取到人格提示词（promptAugment 里没有 copilot.chat 这一条）。'; render(root, ctx, S); return }
    S.trialBusy = true; S.trialErr = ''
    render(root, ctx, S)
    try {
      var ret = null
      if (ctx.ai && typeof ctx.ai.text === 'function') ret = ctx.ai.text(sys, q, { ctx: 'plugin.ai' })
      else if (ctx.ai && typeof ctx.ai.json === 'function') ret = ctx.ai.json(sys + NL() + '（请直接用文字回答，不要 JSON）', q, { ctx: 'plugin.ai' })
      else { S.trialBusy = false; S.trialErr = '当前 ctx.ai 没有可用的文本接口。'; render(root, ctx, S); return }
      Promise.resolve(ret).then(function (r) {
        S.trialBusy = false
        var o = typeof r === 'string' ? r : (r && (r.text || r.content)) ? String(r.text || r.content) : ''
        if (!o || !o.trim()) {
          S.trialErr = 'AI 返回了空内容。可以再试一次，或换一句更具体的问法。'
          render(root, ctx, S); return
        }
        S.trial = storeSet(ctx, K_TRIAL, { at: nowTs(), q: q, out: o.slice(0, 4000), scope: 'copilot.chat' })
        render(root, ctx, S)
      }).catch(function (e) {
        S.trialBusy = false
        S.trialErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 90)
        render(root, ctx, S)
      })
    } catch (e) {
      S.trialBusy = false
      S.trialErr = 'AI 调用异常：' + String((e && e.message) || e).slice(0, 90)
      render(root, ctx, S)
    }
  }

  /* ══════════════ 16. 写操作 ══════════════ */

  function saveCase(ctx, S, draft) {
    var old = draft.id ? findCase(S.cases, draft.id) : null
    var c = normCase({
      id: draft.id || '',
      title: draft.title,
      stem: draft.stem,
      subject: draft.subject,
      focus: draft.focus,
      personaNote: draft.personaNote,
      createdAt: old ? old.createdAt : nowTs(),
      updatedAt: nowTs(),
      usedN: old ? old.usedN : 0
    })
    if (!c) return null
    S.cases = casesSave(ctx, upsertCase(S.cases, c))
    return c
  }

  function saveDrill(ctx, S, c, review) {
    var snapTxt = personaPrompt('copilot.chat')
    var snap = null
    if (cfgGet(ctx).autoSnap) {
      snap = { at: nowTs(), intensity: intensity(ctx), promptText: snapTxt.slice(0, 4200) }
      snapAdd(ctx, snap.intensity, snap.promptText)
      S.snaps = snapsGet(ctx)
    }
    var d = normDrill({
      caseId: c.id, at: nowTs(), myExplain: S.drillText, aiReview: review || null,
      personaSnapshot: snap
    })
    if (!d) return null
    S.drills = drillsSave(ctx, [d].concat(S.drills))
    S.cases = casesSave(ctx, S.cases.map(function (x) {
      return x.id === c.id ? assign({}, x, { usedN: num(x.usedN, 0) + 1, updatedAt: nowTs() }) : x
    }))
    S.drillText = ''
    persistDraft(ctx, S)
    S.insights = insightsOf(S.cases, S.drills)
    toast(ctx, review ? '已记录这一遍 · ' + review.score + ' 分' : '已记录这一遍（未点评）', review ? 'success' : 'info')
    return d
  }

  function deleteCases(ctx, S, ids, label) {
    var gone = S.cases.filter(function (c) { return ids.indexOf(c.id) >= 0 })
    if (!gone.length) return 0
    var goneDrills = S.drills.filter(function (d) { return ids.indexOf(d.caseId) >= 0 })
    undoSet(ctx, gone, goneDrills, label)
    S.drills = drillsSave(ctx, S.drills.filter(function (d) { return ids.indexOf(d.caseId) < 0 }))
    S.cases = casesSave(ctx, S.cases.filter(function (c) { return ids.indexOf(c.id) < 0 }))
    S.selCase = {}
    if (ids.indexOf(S.drillCaseId) >= 0) S.drillCaseId = ''
    S.insights = insightsOf(S.cases, S.drills)
    return gone.length
  }

  /* ══════════════ 17. 事件 ══════════════ */

  function idOf(el, value) {
    var id = el && el.getAttribute && el.getAttribute('data-id')
    return id || value || ''
  }

  function goTab(root, ctx, S, view) {
    if (!VIEWS.some(function (x) { return x.k === view })) return
    S.view = view
    storeSet(ctx, K_LAST_VIEW, view)
    render(root, ctx, S)
  }

  function doAct(ctx, S, root, act, value, el) {
    if (act === 'tab') { goTab(root, ctx, S, value); return }

    /* ── 案例库 ── */
    if (act === 'case-new') {
      S.caseDraft = {
        title: '', stem: '',
        subject: S.caseSubject !== '全部' ? S.caseSubject : '未分类',
        focus: S.caseFocus !== '全部' ? S.caseFocus : '陷阱',
        personaNote: '', id: ''
      }
      persistDraft(ctx, S)
      goTab(root, ctx, S, 'case-edit'); return
    }
    if (act === 'case-edit') {
      var c0 = findCase(S.cases, idOf(el, value))
      if (!c0) return
      S.caseDraft = { id: c0.id, title: c0.title, stem: c0.stem, subject: c0.subject, focus: c0.focus, personaNote: c0.personaNote }
      persistDraft(ctx, S)
      goTab(root, ctx, S, 'case-edit'); return
    }
    if (act === 'case-sel') {
      var sid = el && el.getAttribute('data-id')
      if (!sid) return
      if (S.selCase[sid]) delete S.selCase[sid]
      else S.selCase[sid] = 1
      rerenderBody(ctx, S, root); return
    }
    if (act === 'case-sel-clear') { S.selCase = {}; render(root, ctx, S); return }
    if (act === 'case-del') {
      var d1 = findCase(S.cases, idOf(el, value))
      if (!d1) return
      if (!confirmDo(ctx, '删除案例「' + trunc(d1.title, 30) + '」？' + NL() + NL() + '它下面的练讲记录会一起删掉，删完可以在本页撤销（只保留最近一次）。')) return
      var n1 = deleteCases(ctx, S, [d1.id], '删除案例')
      toast(ctx, '已删除 ' + n1 + ' 个案例，可撤销', 'info')
      render(root, ctx, S); return
    }
    if (act === 'case-batch-del') {
      var ids = Object.keys(S.selCase)
      if (!ids.length) return
      if (!confirmDo(ctx, '删除选中的 ' + ids.length + ' 个案例及其练讲记录？' + NL() + NL() + '删完可以在本页撤销。')) return
      var n2 = deleteCases(ctx, S, ids, '批量删除案例')
      toast(ctx, '已删除 ' + n2 + ' 个案例，可撤销', 'info')
      render(root, ctx, S); return
    }
    if (act === 'undo') {
      var u = undoGet(ctx)
      if (!u) { toast(ctx, '没有可撤销的操作', 'warn'); return }
      var cs = S.cases.slice()
      u.cases.forEach(function (c) { cs = upsertCase(cs, c) })
      S.cases = casesSave(ctx, cs)
      var ds2 = S.drills.slice()
      u.drills.forEach(function (d) {
        var hit = false
        for (var i = 0; i < ds2.length; i++) if (ds2[i].id === d.id) { ds2[i] = d; hit = true; break }
        if (!hit) ds2.unshift(d)
      })
      S.drills = drillsSave(ctx, ds2)
      undoClear(ctx)
      S.insights = insightsOf(S.cases, S.drills)
      toast(ctx, '已恢复 ' + u.cases.length + ' 个案例、' + u.drills.length + ' 条练讲', 'success')
      render(root, ctx, S); return
    }

    /* ── 案例编辑 ── */
    if (act === 'case-save' || act === 'case-save-drill') {
      var cd = S.caseDraft || {}
      if (!flat(cd.title) && !flat(cd.stem)) { toast(ctx, '至少写个标题或题面', 'warn'); return }
      var saved = saveCase(ctx, S, cd)
      if (!saved) { toast(ctx, '保存失败：标题和题面都为空', 'warn'); return }
      S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '陷阱', personaNote: '', id: '' }
      persistDraft(ctx, S)
      S.insights = insightsOf(S.cases, S.drills)
      if (act === 'case-save-drill') {
        S.drillCaseId = saved.id
        S.drillText = ''
        persistDraft(ctx, S)
        goTab(root, ctx, S, 'drill')
      } else {
        toast(ctx, '已保存', 'success')
        goTab(root, ctx, S, 'cases')
      }
      return
    }
    if (act === 'case-cancel') {
      S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '陷阱', personaNote: '', id: '' }
      persistDraft(ctx, S)
      goTab(root, ctx, S, 'cases'); return
    }
    if (act === 'case-del-here') {
      var cur = S.caseDraft && S.caseDraft.id
      if (!cur) return
      if (!confirmDo(ctx, '删除这个案例及其练讲记录？删完可以在案例库撤销。')) return
      deleteCases(ctx, S, [cur], '删除案例')
      S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '陷阱', personaNote: '', id: '' }
      persistDraft(ctx, S)
      toast(ctx, '已删除，可撤销', 'info')
      goTab(root, ctx, S, 'cases'); return
    }

    /* ── 练讲台 ── */
    if (act === 'drill-open') {
      S.drillCaseId = idOf(el, value)
      S.drillErr = ''
      persistDraft(ctx, S)
      goTab(root, ctx, S, 'drill'); return
    }
    if (act === 'drill-back') {
      S.drillCaseId = ''
      persistDraft(ctx, S)
      render(root, ctx, S); return
    }
    if (act === 'drill-clear-text') {
      if (String(S.drillText || '').trim() && !confirmDo(ctx, '清空这一遍的讲法？')) return
      S.drillText = ''
      persistDraft(ctx, S)
      render(root, ctx, S); return
    }
    if (act === 'drill-review') {
      var taR = root.querySelector('[data-act="drill-text"]')
      if (taR) S.drillText = String(taR.value || '')
      askReview(ctx, root, S); return
    }
    if (act === 'drill-save-only') {
      var taS = root.querySelector('[data-act="drill-text"]')
      if (taS) S.drillText = String(taS.value || '')
      var cs1 = findCase(S.cases, S.drillCaseId)
      if (!cs1) { toast(ctx, '先选一个案例', 'warn'); return }
      if (!String(S.drillText || '').trim()) { toast(ctx, '先写下你的讲法', 'warn'); return }
      saveDrill(ctx, S, cs1, null)
      render(root, ctx, S); return
    }
    if (act === 'drill-del') {
      var did = idOf(el, value)
      if (!did) return
      if (!confirmDo(ctx, '删除这一条练讲记录？')) return
      S.drills = drillsSave(ctx, S.drills.filter(function (d) { return d.id !== did }))
      S.cases = casesSave(ctx, S.cases.map(function (x) {
        var n = S.drills.filter(function (d) { return d.caseId === x.id }).length
        return assign({}, x, { usedN: n })
      }))
      S.insights = insightsOf(S.cases, S.drills)
      toast(ctx, '已删除', 'info')
      render(root, ctx, S); return
    }

    /* ── 人格页 ── */
    if (act === 'level' && LEVELS.indexOf(value) >= 0) {
      setIntensity(ctx, value)
      S.lv = value
      if (cfgGet(ctx).autoSnap) {
        snapAdd(ctx, value, personaPrompt('copilot.chat'))
        S.snaps = snapsGet(ctx)
      }
      S.insights = insightsOf(S.cases, S.drills)
      toast(ctx, '人格浓度已切到「' + value + '」', 'success')
      render(root, ctx, S); return
    }
    if (act === 'ai-trial') { askTrial(ctx, root, S); return }
    if (act === 'trial-to-case') {
      var r0 = S.trial
      if (!r0) return
      S.caseDraft = {
        id: '', title: trunc(r0.q, 40) || '试跑存下的案例',
        stem: r0.q, subject: '未分类', focus: '陷阱',
        personaNote: String(r0.out || '').slice(0, 1600)
      }
      persistDraft(ctx, S)
      toast(ctx, '已带到编辑器，补上错误模式就能存', 'info')
      goTab(root, ctx, S, 'case-edit'); return
    }
    if (act === 'example-to-case') {
      var ex = null
      for (var i = 0; i < DIG_EXAMPLES.length; i++) if (DIG_EXAMPLES[i].id === value) ex = DIG_EXAMPLES[i]
      if (!ex) return
      var exist = null
      S.cases.forEach(function (c) { if (flat(c.stem) === flat(ex.q)) exist = c })
      if (exist) { toast(ctx, '这道题已经在案例库里了', 'info'); S.drillCaseId = exist.id; goTab(root, ctx, S, 'drill'); return }
      var cc = normCase({
        title: ex.title, stem: ex.q,
        subject: SUBJECTS.indexOf(ex.topic) >= 0 ? ex.topic : '其他通病',
        focus: '陷阱', personaNote: ex.point
      })
      S.cases = casesSave(ctx, upsertCase(S.cases, cc))
      S.insights = insightsOf(S.cases, S.drills)
      toast(ctx, '已存为案例：' + trunc(ex.title, 20), 'success')
      render(root, ctx, S); return
    }

    /* ── 导出与设置 ── */
    if (act === 'export-json') {
      var payload = {
        schema: SCHEMA, plugin: PID, version: VERSION, exportedAt: new Date().toISOString(),
        count: { cases: S.cases.length, drills: S.drills.length, snaps: S.snaps.length },
        cases: S.cases, drills: S.drills, snaps: S.snaps
      }
      try {
        ctx.api.download('武忠祥严谨避坑_教学档案_' + stamp() + '.json', JSON.stringify(payload, null, 2), 'application/json')
        toast(ctx, '已导出 ' + S.cases.length + ' 个案例、' + S.drills.length + ' 条练讲', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'export-md') {
      try {
        ctx.api.download('武忠祥严谨避坑_教学档案_' + stamp() + '.md', reportMD(ctx, S), 'text/markdown;charset=utf-8')
        toast(ctx, '教学档案已导出', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'imp-json-do') {
      var ta = root.querySelector('[data-act="imp-json"]')
      importJSON(ctx, S, ta ? ta.value : S.impJson)
      render(root, ctx, S); return
    }
    if (act === 'clear-all') {
      if (!S.cases.length && !S.drills.length) { toast(ctx, '本来就是空的', 'warn'); return }
      if (!confirmDo(ctx, '清空全部 ' + S.cases.length + ' 个案例、' + S.drills.length + ' 条练讲？' + NL() + NL() + '这个操作不能撤销 —— 建议先「导出 JSON（可粘回）」。')) return
      S.cases = casesSave(ctx, [])
      S.drills = drillsSave(ctx, [])
      S.snaps = snapsSave(ctx, [])
      undoClear(ctx)
      S.selCase = {}
      S.drillCaseId = ''
      S.insights = insightsOf(S.cases, S.drills)
      toast(ctx, '已清空', 'info')
      render(root, ctx, S); return
    }
    if (act === 'cfg') {
      var patch = {}
      patch[value] = !S.cfg[value]
      S.cfg = cfgSet(ctx, patch)
      render(root, ctx, S); return
    }
  }

  function importJSON(ctx, S, raw) {
    var txt = String(raw || '').trim()
    if (!txt) { S.impJsonMsg = '还是空的 —— 把 JSON 内容粘进来。'; S.impJsonOk = false; return }
    var obj = null
    try { obj = JSON.parse(txt) } catch (e) {
      S.impJsonMsg = 'JSON 解析失败：' + String((e && e.message) || e).slice(0, 80)
      S.impJsonOk = false
      return
    }
    var cs = Array.isArray(obj) ? obj : (obj && Array.isArray(obj.cases) ? obj.cases : null)
    if (!cs) { S.impJsonMsg = '结构不对：应是 {cases:[...],drills:[...]} 或案例数组。'; S.impJsonOk = false; return }
    var ds = (obj && Array.isArray(obj.drills)) ? obj.drills : []
    var added = 0, updated = 0, skipped = 0
    var merged = S.cases.slice()
    cs.forEach(function (x) {
      var c = normCase(x)
      if (!c) { skipped++; return }
      var hit = false
      for (var i = 0; i < merged.length; i++) if (merged[i].id === c.id) { merged[i] = c; hit = true; break }
      if (hit) updated++
      else { merged.unshift(c); added++ }
    })
    S.cases = casesSave(ctx, merged)
    var dm = S.drills.slice()
    var dAdd = 0
    ds.forEach(function (x) {
      var d = normDrill(x)
      if (!d) { skipped++; return }
      var hit2 = false
      for (var j = 0; j < dm.length; j++) if (dm[j].id === d.id) { dm[j] = d; hit2 = true; break }
      if (!hit2) { dm.unshift(d); dAdd++ }
    })
    S.drills = drillsSave(ctx, dm)
    if (obj && Array.isArray(obj.snaps)) {
      var sm = S.snaps.slice()
      obj.snaps.map(normSnap).filter(Boolean).forEach(function (s) { sm.push(s) })
      sm.sort(function (a, b) { return b.at - a.at })
      S.snaps = snapsSave(ctx, sm)
    }
    S.insights = insightsOf(S.cases, S.drills)
    S.impJsonMsg = '合并完成：案例新增 ' + added + '、覆盖 ' + updated + '；练讲新增 ' + dAdd
      + (skipped ? '；跳过 ' + skipped + ' 条无效数据' : '') + '。'
    S.impJsonOk = true
    S.impJson = ''
  }

  function reportMD(ctx, S) {
    var st = overallStats(S.cases, S.drills)
    var wd = weakDimOf(S.drills)
    var lines = []
    lines.push('# 武忠祥·严谨避坑 · 教学档案')
    lines.push('')
    lines.push('> 生成时间：' + new Date().toLocaleString())
    lines.push('> 案例：' + st.cases + ' · 练讲：' + st.drills + ' · 平均分：' + scoreText(st.avg) + ' · 当前浓度：' + S.lv)
    if (wd) lines.push('> 最常失守：' + wd.k + ' ' + wd.label + '（' + Math.round(wd.no / wd.total * 100) + '% 不达标）')
    lines.push('')
    lines.push('## 案例与练讲记录')
    lines.push('')
    S.cases.forEach(function (c) {
      var own = drillsOfCase(S.drills, c.id)
      lines.push('### ' + c.title + '（错误模式：' + c.subject + ' · 重点：' + c.focus + '）')
      lines.push('')
      if (c.stem) lines.push('**题目**：' + flat(c.stem))
      lines.push('')
      if (c.personaNote) { lines.push('**人格备注**：' + c.personaNote); lines.push('') }
      if (!own.length) { lines.push('_还没练讲过。_'); lines.push(''); return }
      lines.push('| 第几遍 | 时间 | 分数 | 浓度 |')
      lines.push('|---|---|---|---|')
      own.forEach(function (d, i) {
        lines.push('| ' + (i + 1) + ' | ' + timeText(d.at) + ' | '
          + (d.reviewed ? d.aiReview.score : '未点评') + ' | '
          + (d.personaSnapshot ? d.personaSnapshot.intensity : '—') + ' |')
      })
      lines.push('')
      var last = own[own.length - 1]
      lines.push('**最近一遍的讲法**：')
      lines.push('')
      lines.push('```')
      lines.push(last.myExplain)
      lines.push('```')
      lines.push('')
      if (last.reviewed) {
        if (last.aiReview.dims.length) {
          lines.push('**四条点评**：')
          last.aiReview.dims.forEach(function (d) { lines.push('- ' + (d.ok ? '[达标] ' : '[欠缺] ') + d.k + ' ' + d.label + '：' + (d.note || '')) })
          lines.push('')
        }
        if (last.aiReview.gaps.length) { lines.push('**缺什么**：' + last.aiReview.gaps.join('；')); lines.push('') }
        if (last.aiReview.better) { lines.push('**更好怎么讲**：' + last.aiReview.better); lines.push('') }
      }
    })
    lines.push('## 五步方法论')
    lines.push('')
    METHOD_CARDS.forEach(function (c) { lines.push('- **' + c.k + ' ' + c.t + '**：' + flat(c.body)) })
    return lines.join(NL())
  }

  function rerenderList(ctx, S, root, region, html) {
    var box = root.querySelector('[data-region="' + region + '"]')
    if (box) box.innerHTML = html
  }
  function rerenderBody(ctx, S, root) {
    var box = root.querySelector('[data-region="body"]')
    if (!box) { render(root, ctx, S); return }
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0]
    if (!cur) return
    try { box.innerHTML = cur.f(ctx, S) } catch (e) { render(root, ctx, S) }
  }
  function persistDraft(ctx, S) {
    S.draftStore = { case: S.caseDraft, drillText: S.drillText, drillCaseId: S.drillCaseId }
    storeSet(ctx, K_DRAFT, S.draftStore)
  }

  function onInput(ctx, S, root, el) {
    var act = el.getAttribute && el.getAttribute('data-act')
    if (!act) return
    if (act === 'case-q') {
      S.caseQ = el.value
      rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S))
      return
    }
    if (act === 'cd-title' || act === 'cd-stem' || act === 'cd-note') {
      var d = S.caseDraft || {}
      if (act === 'cd-title') d.title = el.value
      else if (act === 'cd-stem') d.stem = el.value
      else d.personaNote = el.value
      S.caseDraft = d
      persistDraft(ctx, S)
      return
    }
    if (act === 'drill-text') {
      S.drillText = el.value
      persistDraft(ctx, S)
      return
    }
    if (act === 'trial-q') { S.trialQ = el.value; return }
    if (act === 'imp-json') { S.impJson = el.value; return }
  }

  /* ══════════════ 18. Shell ══════════════ */

  function stateOf(ctx) {
    var draft = storeGet(ctx, K_DRAFT, null) || {}
    var v = 'overview'
    try { if (ctx && ctx.keep && typeof ctx.keep.get === 'function') v = ctx.keep.get(K_LAST_VIEW) || v } catch (e) { }
    var cases = casesGet(ctx)
    var drills = drillsGet(ctx)
    var S = {
      cases: cases,
      drills: drills,
      snaps: snapsGet(ctx),
      cfg: cfgGet(ctx),
      lv: intensity(ctx),
      view: VIEWS.some(function (x) { return x.k === v }) ? v : 'overview',
      caseQ: '', caseFocus: '全部', caseSubject: '全部', caseSort: 'updated',
      selCase: {},
      caseDraft: (draft && draft.case) ? draft.case : { title: '', stem: '', subject: '未分类', focus: '陷阱', personaNote: '', id: '' },
      drillCaseId: (draft && draft.drillCaseId) ? String(draft.drillCaseId) : '',
      drillText: (draft && draft.drillText) ? String(draft.drillText) : '',
      draftStore: { case: (draft && draft.case) || null, drillText: (draft && draft.drillText) || '', drillCaseId: (draft && draft.drillCaseId) || '' },
      revBusy: false, drillErr: '',
      trial: storeGet(ctx, K_TRIAL, null),
      trialBusy: false, trialErr: '', trialQ: '',
      impJson: '', impJsonMsg: '', impJsonOk: false,
      golden: ''
    }
    S.insights = insightsOf(cases, drills)
    S.golden = pickGolden(cases.length + drills.length)
    return S
  }

  function pickGolden(seed) {
    var all = []
    QUOTES.forEach(function (g) { g.items.forEach(function (q) { all.push(q) }) })
    if (!all.length) return ''
    var idx = Math.abs(hashStr(String(seed) + ':' + dkey()) % all.length)
    return all[idx]
  }

  function render(root, ctx, S) {
    if (!root) return
    root.__wzS = S
    var tabs = VIEWS.filter(function (v) { return !v.hide })
    var header = '<div class="' + NS + 'tabs" role="tablist">'
      + tabs.map(function (v) {
        return '<button class="' + NS + 'tab' + (S.view === v.k ? ' on' : '') + '" data-act="tab" data-v="' + v.k + '" role="tab"'
          + ' aria-selected="' + (S.view === v.k ? 'true' : 'false') + '">' + esc(v.t) + '</button>'
      }).join('') + '</div>'
    var u = undoGet(ctx)
    var undoBar = u
      ? '<div data-region="undobar"><div class="' + NS + 'note info" style="margin:0"><div><b>刚' + esc(u.label) + ' ' + u.cases.length + ' 个案例</b>'
        + '<span style="margin-left:8px"><button class="' + NS + 'btn sm pri" data-act="undo">撤销</button></span></div></div></div>'
      : '<div data-region="undobar"></div>'
    var cur = VIEWS.filter(function (v) { return v.k === S.view })[0] || VIEWS[0]
    var body = ''
    try { body = cur.f(ctx, S) } catch (e) {
      body = '<div class="' + NS + 'note warn"><div><b>这个视图渲染失败了</b>'
        + esc((e && e.message) || e) + ' —— 切到「案例库」还能继续用。</div></div>'
    }
    root.innerHTML = '<div class="' + NS + 'page">' + header + undoBar + '<div data-region="body">' + body + '</div></div>'
  }

  function bind(root, ctx, S) {
    if (!root || root.__wzBound) return
    root.__wzBound = true
    /* 【为什么要读 root.__wzS 而不是闭包里的 S】工具页可能被宿主复用同一个 DOM 节点重新
     * mount（旧监听还在、__wzBound 仍为 true，bind 直接 return）。闭包抓旧 S 会让第二次
     * 打开后所有点击写进死掉的 state ——「点了没反应」。 */
    root.addEventListener('click', function (ev) {
      var t = ev.target
      for (var i = 0; i < 6 && t && t !== root; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        doAct(ctx, root.__wzS, root, a, t.getAttribute('data-v'), t)
        return
      }
    })
    root.addEventListener('input', function (ev) { onInput(ctx, root.__wzS, root, ev.target) })
    root.addEventListener('change', function (ev) {
      var S = root.__wzS
      var el = ev.target
      if (!el || !el.getAttribute) return
      var a = el.getAttribute('data-act')
      if (a === 'case-focus') { S.caseFocus = el.value; rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S)); return }
      if (a === 'case-subject') { S.caseSubject = el.value; rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S)); return }
      if (a === 'case-sort') { S.caseSort = el.value; rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S)); return }
      if (a === 'cd-subject' || a === 'cd-focus') {
        var d = S.caseDraft || {}
        if (a === 'cd-subject') d.subject = SUBJECTS.indexOf(el.value) >= 0 ? el.value : '未分类'
        else d.focus = FOCI.indexOf(el.value) >= 0 ? el.value : '陷阱'
        S.caseDraft = d
        persistDraft(ctx, S)
        return
      }
      onInput(ctx, S, root, el)
    })
  }

  function migrate(ctx) {
    var v = num(storeGet(ctx, K_SCHEMA, 0))
    if (v === SCHEMA) return
    dataEnsure(ctx)
    storeSet(ctx, K_SCHEMA, SCHEMA)
  }
  function dataEnsure(ctx) {
    if (!Array.isArray(storeGet(ctx, K_CASES, null))) storeSet(ctx, K_CASES, [])
    if (!Array.isArray(storeGet(ctx, K_DRILLS, null))) storeSet(ctx, K_DRILLS, [])
    if (!Array.isArray(storeGet(ctx, K_SNAPS, null))) storeSet(ctx, K_SNAPS, [])
  }

  function mount(el, ctx) {
    style(ctx)
    migrate(ctx)
    var S = stateOf(ctx)
    render(el, ctx, S)
    bind(el, ctx, S)
    var onKey = function (ev) {
      if (ev.key === 'Escape' && S.view === 'case-edit') {
        S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '陷阱', personaNote: '', id: '' }
        persistDraft(ctx, S)
        goTab(el, ctx, S, 'cases')
      }
    }
    el.addEventListener('keydown', onKey)
    return function () {
      el.removeEventListener('keydown', onKey)
      el.innerHTML = ''
    }
  }

  /* ══════════════ 19. 面板 ══════════════ */

  function panel(ctx) {
    style(ctx)
    if (!cfgGet(ctx).showPanel) return ''
    var cases = casesGet(ctx)
    var drills = drillsGet(ctx)
    var st = overallStats(cases, drills)
    var wd = weakDimOf(drills)
    var lv = intensity(ctx)
    var meta = INTENSITY.filter(function (x) { return x.k === lv })[0] || INTENSITY[1]
    var due = cases.filter(function (c) { return !drills.some(function (d) { return d.caseId === c.id }) }).length
    return '<div class="' + NS + 'panel">'
      + '<div class="' + NS + 'top"><span>' + I('cpGear', '严') + ' 武忠祥·严谨避坑</span><span class="' + NS + 'pill">' + esc(lv) + '</span></div>'
      + '<div class="' + NS + 'meter"><i style="width:' + meta.meter + '%"></i></div>'
      + '<div style="color:var(--text-secondary)">条件 → 步骤 → 符号 → 陷阱</div>'
      + '<div style="color:var(--text-secondary)">案例 ' + st.cases + ' 个 · 练讲 ' + st.drills + ' 遍'
      + (st.avg == null ? '' : ' · 均分 ' + st.avg) + '</div>'
      + (wd ? '<div style="color:var(--text-secondary);font-size:11px">最弱：' + esc(wd.k + ' ' + wd.label) + '</div>' : '')
      + (due ? '<div style="color:var(--text-secondary);font-size:11px">还有 ' + due + ' 个案例没练过</div>' : '')
      + '</div>'
  }

  /* ══════════════ 20. 注册（契约原样保留） ══════════════ */

  var api = {
    id: 'wuzhongxiang-strict', name: '武忠祥·严谨避坑人格', version: VERSION, author: '内置',
    desc: '武忠祥人格 + 题型归纳/挖坑纠错，覆盖教练/出题/判分/拍题。工作台按错误模式归档案例，'
      + '可按「条件/步骤/符号/陷阱」四条点评练讲并追踪进步。',
    tools: [{ id: 'wuzhongxiang-strict-page', title: '武忠祥·严谨避坑', icon: '' + U.icon('cpGear') + '', mount: function (el, ctx) { return mount(el, ctx) } }],
    panels: [{ id: 'wz-today', title: '武忠祥·严谨避坑', icon: '' + U.icon('cpGear') + '', width: 310, height: 210, render: function (ctx) { return panel(ctx) } }],
    config: [{ key: 'intensity', label: '人格浓度', type: 'select', default: '标准', options: ['克制', '标准', '充分'] }],
    queries: [
      { key: 'wz-method', label: '武忠祥·严谨避坑方法论', run: function (ctx) {
        var methods = function () { return ['梳理概念', '例题示范', '拆解经典错误', '一题多解', '方法归纳'] }
        return '方法论：' + methods().join(' → ') + '。先讲定理适用条件，再不跳步地推导；顺着最易犯的错演算到岔口，点破零分点，最后归纳固定套路。（浓度：' + intensity(ctx) + '）'
      } },
      { key: 'wz-intensity', label: '武忠祥·严谨避坑人格浓度', run: function (ctx) {
        var v = intensity(ctx)
        return '武忠祥·严谨避坑当前人格浓度为「' + v + '」。' + (v === '克制' ? '只讲框架，少用口头禅。' : (v === '充分' ? '可多用标志性金句。' : '按老师本色讲解。')) + '可在插件配置里调整。'
      } },
      { key: 'wz-cases', label: '武忠祥·严谨避坑教学案例', run: function (ctx) {
        var cases = casesGet(ctx)
        var drills = drillsGet(ctx)
        if (!cases.length) return '武忠祥工作台里还没有教学案例。打开工作台 → 案例库，把反复错的题按错误模式归档。'
        var st = overallStats(cases, drills)
        var wd = weakDimOf(drills)
        return '教学案例 ' + st.cases + ' 个，练讲 ' + st.drills + ' 遍'
          + (st.avg == null ? '' : '，平均 ' + st.avg + ' 分')
          + (wd ? '。最常失守的是「' + wd.k + ' ' + wd.label + '」' : '') + '。'
      } },
      { key: 'wz-drill', label: '武忠祥·严谨避坑练讲情况', run: function (ctx) {
        var drills = drillsGet(ctx)
        if (!drills.length) return '还没有练讲记录。练讲台的设计是：选案例 → 先写条件、再一步不跳地推 → AI 按四条点评。'
        return '最近 ' + Math.min(3, drills.length) + ' 次练讲：' + drills.slice(0, 3).map(function (d) {
          return (d.reviewed ? d.aiReview.score + ' 分' : '未点评')
        }).join('；') + '。'
      } },
    ],
    shortcuts: [{ key: 'alt+w', label: '打开武忠祥·严谨避坑工作台', run: function (ctx) { try { ctx.api.goTool('wuzhongxiang-strict-page') } catch (e) { } } }],
    memory: '用户装有「武忠祥·严谨避坑」插件，覆盖教练/出题/判分/拍题/方法卡/例题六个场景。方法论：梳理概念、例题示范、拆解经典错误、一题多解、方法归纳。用户提到该老师或对应解题风格时，按其人格与方法组织回答；人格浓度可在插件配置里调。',

    /* ★ 原样保留：六条 promptAugment 的 ctx / name / note / build 与常量文本逐字不动 */
    promptAugment: [
      { ctx: 'copilot.chat', name: '教练·武忠祥', note: '全程以武忠祥风格讲题答疑（不门控，覆盖教练全对话）', build: function () { return WZ_PERSONA + WZ_METHOD + wzExtra() } },
      { ctx: 'quiz.gen', name: '出题·武忠祥', note: '考核心考点+设经典陷阱', build: function () { return WZ_PERSONA + WZ_QUIZ } },
      { ctx: 'quiz.answer', name: '判分讲解·武忠祥', note: '先定性再定量、拆经典错误', build: function () { return WZ_PERSONA + WZ_METHOD + wzExtra() } },
      { ctx: 'photo.analyze', name: '拍题·武忠祥', note: '识别题型→匹配方法→避坑', build: function () { return WZ_PERSONA + WZ_METHOD + wzExtra() } },
      { ctx: 'insp.gen', name: '方法卡·武忠祥', note: '概念→例题→经典错误→一题多解→归纳', build: function () { return WZ_CARD } },
      { ctx: 'insp.example', name: '例题·武忠祥', note: '规范步骤不跳步、点破易错', build: function () { return WZ_PERSONA + WZ_METHOD + wzExtra() } }
    ]
  }

  if (typeof window !== 'undefined' && window.__WZ_DEBUG__) {
    window.__wzInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, stamp: stamp, hashStr: hashStr, I: I,
      intensity: intensity, setIntensity: setIntensity, cfgGet: cfgGet, cfgSet: cfgSet,
      METHOD_CARDS: METHOD_CARDS, SCOPES: SCOPES, ERROR_MODES: ERROR_MODES, DIG_EXAMPLES: DIG_EXAMPLES,
      TYPE_CARDS: TYPE_CARDS, INTENSITY: INTENSITY, QUOTES: QUOTES,
      normCase: normCase, normDrill: normDrill, normSnap: normSnap, normReview: normReview,
      casesGet: casesGet, casesSave: casesSave, upsertCase: upsertCase, findCase: findCase,
      drillsGet: drillsGet, drillsSave: drillsSave, drillsOfCase: drillsOfCase,
      snapsGet: snapsGet, snapAdd: snapAdd, undoGet: undoGet, undoSet: undoSet,
      overallStats: overallStats, trendOf: trendOf, weakDimOf: weakDimOf, insightsOf: insightsOf,
      reviewSysPrompt: reviewSysPrompt, personaPrompt: personaPrompt, reportMD: reportMD,
      importJSON: importJSON, mount: mount, VIEWS: VIEWS, MAX_CASES: MAX_CASES,
      WZ_PERSONA: WZ_PERSONA, WZ_METHOD: WZ_METHOD, WZ_QUIZ: WZ_QUIZ, WZ_CARD: WZ_CARD, wzExtra: wzExtra,
    }
  }

  PluginBus.register(api)
})()
