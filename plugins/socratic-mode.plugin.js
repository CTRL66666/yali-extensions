/* socratic-mode.plugin.js — 苏格拉底追问模式 · v1.4.0
 *
 * 【为什么从"人格说明页"变成"教练工作台"】
 * v1.3 有三档层级设计、提问模板、会话示例和一次试跑 —— 看完就没了，什么都留不下。
 * 用户三次判定这类插件"浅显、像半制品"，问题不在文案，在于**没有自己的业务实体**。
 *
 * v1.4 把它做成能积累教学资产的工作台：
 *   · cases 教学案例：按**追问类型**归档（概念澄清 / 反例逼问 / 边界条件 / 迁移应用），
 *     完整 CRUD + 搜索 + 按 focus 筛选 + 批量删除（可撤销）。
 *   · drills 练讲记录：选一个案例 → 你扮演**教练**，用苏格拉底方式回应一个卡住的同学
 *     → AI 按「只给提示没给答案 / 追问指向下一步 / 必要时切回直接讲解」三条点评
 *     → 记录。并且每一轮都问自己一次「我这轮忍住了没直接给答案吗」，自评 + AI 评分开记。
 *   · snapshots 人格快照：记录当时用的强度与提示词原文，用于归因
 *     "换档以后我是更能忍了，还是一直在硬扛"。
 *
 * 【绝不改动的契约】下方 api.promptAugment 是历史契约，逐字保留：
 *   market-plugins.test.ts 断言「苏格拉底」「引导」与仲裁段；
 *   prompt-augment.test.ts 真重放后断言只有一条 copilot.chat 拓展器。
 *   本文件只加能力面，不动那一段的任何一个字符。
 *   · id 'socratic-mode' / version 1.4.0 / 工具 'socratic-page' / 面板 'sq-today'；
 *   · 查询 'sq-strength' / config key 'strength' / LEVELS ['轻推','中等','死不松口']；
 *   · 快捷键 alt+s / memory 原样保留。
 *
 * 【数据口径】仲裁条款是唯一事实源；cases/drills 存本机 ctx.data，
 *   不进 Store 主集合、不参与云同步。
 */
;(function () {
  'use strict'

  var VERSION = '1.4.0'
  var PID = 'socratic-mode'
  var NS = 'sq-'
  var DEF = '中等'
  var LEVELS = ['轻推', '中等', '死不松口']
  var SCHEMA = 2

  var K_CASES = 'sqCases'
  var K_DRILLS = 'sqDrills'
  var K_SNAPS = 'sqSnaps'
  var K_DRAFT = 'sqDraft'
  var K_UNDO = 'sqUndo'
  var K_SCHEMA = 'sqSchema'
  var K_TRIAL = 'sqTrial'
  var K_CFG = 'sqCfg'
  var K_LAST_VIEW = 'sqLastView'

  var MAX_CASES = 400
  var MAX_DRILLS = 2000
  var MAX_SNAPS = 80
  var STEM_MAX = 4000
  var EXPLAIN_MAX = 4000

  var FOCI = ['概念', '方法', '陷阱', '迁移']
  /* 苏格拉底的案例按「追问类型」分类 —— 这是它与两个语气人格最本质的差别 */
  var SUBJECTS = ['概念澄清', '反例逼问', '边界条件', '迁移应用', '未分类']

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

  function level(ctx) {
    try {
      var v = String((ctx && ctx.config ? ctx.config('strength') : '') || '')
      if (!v && typeof window !== 'undefined' && window.PluginBus && typeof window.PluginBus.config === 'function') v = String(window.PluginBus.config(PID, 'strength') || '')
      return LEVELS.indexOf(v) >= 0 ? v : DEF
    } catch (e) { return DEF }
  }
  function setLevel(ctx, v) {
    if (LEVELS.indexOf(v) < 0) return false
    try { if (ctx && typeof ctx.config === 'function') ctx.config('strength', v) } catch (e) { }
    try { if (ctx && ctx.keep && typeof ctx.keep.set === 'function') ctx.keep.set('sqLevel', v) } catch (e) { }
    try { if (typeof window !== 'undefined' && window.PluginBus && typeof window.PluginBus.config === 'function') window.PluginBus.config(PID, 'strength', v) } catch (e) { }
    return true
  }
  function cfgGet(ctx) {
    var d = { showPanel: true, showTemplates: true, showExamples: true, autoSnap: true }
    var got = storeGet(ctx, K_CFG, null)
    if (!got || typeof got !== 'object') return d
    d.showPanel = got.showPanel !== false
    d.showTemplates = got.showTemplates !== false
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
  function idxOf(v) { var i = LEVELS.indexOf(v); return i < 0 ? 1 : i }

  /** UI 展示用的规则文字，与 api.promptAugment.build 里的三档口径一致（只读投影） */
  function ruleText(st) {
    return st === '轻推'
      ? '先给一个方向性提示；学生仍卡住时再逐步追问。'
      : (st === '死不松口'
        ? '无论学生怎么要，都绝不给出最终答案或完整步骤；只允许追问与最小提示，直到学生自己说出正确思路。'
        : '每轮只给一小步提示或一个反问，把关键推理跳跃留给学生自己完成。')
  }

  /* ══════════════ 2. 可读投影：三档设计 / 提问模板 / 会话 / 判据 ══════════════ */

  var LEVEL_DESIGN = [
    { k: '轻推', depth: 1, meter: 33, hint: '给方向，卡住再追',
      give: '可以较快给出结论；先给一个方向性提示，学生仍卡住时逐步追问。',
      ask: '每轮 1 个方向性问题，指向「先看哪里」。',
      hold: '首轮不报数；第二轮仍无进展就给关键一步。',
      demo: ['学生：这道题一点思路都没有。', '教练：先别看答案，把已知条件圈出来，告诉我哪一个你最不确定？'],
      fit: '适合刚开始引导、或时间紧但还想让学生自己走第一步。',
      risk: '拦得浅，容易滑回直接给答案——它是「引导入门档」，不是「严格档」。' },
    { k: '中等', depth: 2, meter: 66, hint: '只给一小步，关键跳跃留给你',
      give: '每轮只给一小步提示或一个反问，把关键推理跳跃留给学生自己完成。',
      ask: '每轮 1-2 个具体问题，指向「这一步为什么成立」。',
      hold: '公式与术语可直接给；推导的关键一步留给学生。连续两轮无进展才给该步结论。',
      demo: ['学生：直接告诉我最后等于多少吧。', '教练：先不报数。你现在卡在哪一步？是没认出结构，还是认出了但不敢用？'],
      fit: '默认档。日常刷题与教练答疑平衡最好：既不代写，也不把人卡死。',
      risk: '对基础很弱的同学可能偏硬——那种情况可临时切「轻推」。' },
    { k: '死不松口', depth: 3, meter: 100, hint: '绝不报答案，直到你自己说出来',
      give: '无论学生怎么要，都绝不给出最终答案或完整步骤；只允许追问与最小提示。',
      ask: '每轮只给 1 个最小提示 + 1 个反问，指向「你已经写出的那一行」。',
      hold: '不给数值结论、不给完整步骤；学生自己说出正确思路后才确认。',
      demo: ['学生：就给个数，求你了。', '教练：数与完整步骤都不会给。把你已经写出的第一行发我，我们从那一行往下推。'],
      fit: '适合考前查漏、明知学生会但爱偷懒、或需要建立「自己推」的信心时。',
      risk: '情绪明显烦躁或时间极紧时别硬扛，按切回判据直接讲。' },
  ]

  /** 经典提问模板库（从三十二条压到十二条 —— 重心已移到案例库与练讲台） */
  var TEMPLATES = [
    { cat: '概念澄清', q: '你能用一句话说出这个定理的前提是什么吗？',
      when: '学生把定理当公式套，却说不清适用条件时。', follow: '如果去掉其中一个条件，结论还成立吗？举个反例试试。' },
    { cat: '概念澄清', q: '「连续」和「可导」在你心里是一回事吗？各举一个例子。',
      when: '两个概念被混用时。', follow: '那 |x| 在 0 点属于哪一种？为什么？' },
    { cat: '概念澄清', q: '如果要把这道题讲给完全没学过的人，第一步你会说什么？',
      when: '学生自以为懂了但讲不出来时（费曼式检验）。', follow: '你刚才那句话里哪个词自己也没定义清楚？' },
    { cat: '概念澄清', q: '题目要求的是「存在」还是「唯一」？这两者的证明差在哪？',
      when: '存在性与唯一性被混为一谈时。', follow: '你现在的证明只覆盖了哪一种？' },
    { cat: '反例逼问', q: '如果你这个结论是对的，取一个最简单的特殊值试试，还成立吗？',
      when: '学生提出一个看起来很美但可疑的结论时。', follow: '这个反例说明哪一步前提被你偷偷用了？' },
    { cat: '反例逼问', q: '你能构造一个满足条件但结论不成立的例子吗？',
      when: '要让学生自己发现「条件不够」时。', follow: '这个反例里哪个条件是多余的、哪个是缺的？' },
    { cat: '反例逼问', q: '你刚才说「一定」，是「对所有」还是「对很多」？差别在哪？',
      when: '学生把充分条件当充要条件时。', follow: '找一个让它不成立的实例，哪怕很怪。' },
    { cat: '边界条件', q: '这个式子在端点处有定义吗？你代进去过吗？',
      when: '求收敛域、定义域、分段点时。', follow: '端点的敛散性和区间内部是同一套判据吗？' },
    { cat: '边界条件', q: '这个定理要求闭区间连续、开区间可导，你的函数在端点满足吗？',
      when: '要用中值定理却没验前提时。', follow: '端点不连续的话，定理还给你保证了什么？' },
    { cat: '迁移应用', q: '这道题的本质结构，和你上周做过的哪一道是同一类？',
      when: '学生做不出但见过类似题时。', follow: '把两道题的共同点写在纸上，差别写在旁边。' },
    { cat: '迁移应用', q: '你能自己造一道能用今天这个方法的题吗？',
      when: '检验是否真会（输出比输入更难）。', follow: '你造的题里，陷阱埋在哪一步？' },
    { cat: '迁移应用', q: '你能把今天的方法写成三步口诀，让明天的自己照着走吗？',
      when: '收尾固化、把方法变成可迁移的程序。', follow: '这三步里哪一步最容易漏？给它加个提醒。' },
  ]

  /** 不给答案的会话示例（从十四段压到六段） */
  var SESSIONS = [
    { id: 'sq-01', topic: '概念澄清', title: '「直接给个数」被拦下',
      q: '学生：lim(x→0)(tan x − sin x)/x³ 等于多少？直接告诉我。',
      turns: [
        ['学生', '直接给个数吧，我不想推了。'],
        ['教练', '先不报数。你现在卡在哪一步：是没认出结构，还是认出了但不敢用？'],
        ['学生', '我知道要换等价无穷小，但减完是 0。'],
        ['教练', '好，你抓到了「减完是 0」这个信号。那这一步成立吗？前提满足了吗？'],
        ['学生', '……等价无穷小只能在乘除里换，加减不行。'],
        ['教练', '对。那你能把「差」变成「积」吗？把 tan x 提出来试试。'],
        ['学生', 'tan x(1−cos x)，然后 x·(1/2)x² / x³ = 1/2！我自己推出来了。'],
      ],
      break: '学生自己说出了「加减不能直换」与「化差为积」两步。', lv: '中等' },
    { id: 'sq-02', topic: '反例逼问', title: '用反例钉住条件',
      q: '学生：只要函数连续，中值定理就能用吧？',
      turns: [
        ['学生', '连续就能用拉格朗日吧？'],
        ['教练', '你能构造一个连续、但中值定理给不出结论的例子吗？'],
        ['学生', '想不出来……'],
        ['教练', '换个小问题：闭区间连续、开区间也要可导。如果少一个，会怎样？'],
        ['学生', '哦！|x| 在 [−1,1] 连续，但 0 点不可导，所以不能直接用。'],
        ['教练', '很好。那这个例子告诉你定理的前提是什么？'],
        ['学生', '闭区间连续 + 开区间可导，两个都要，缺一不可。'],
      ],
      break: '学生自己构造了 |x| 反例并说出了两条前提。', lv: '中等' },
    { id: 'sq-03', topic: '边界条件', title: '端点那一块钱',
      q: '学生：Σ xⁿ/(n·2ⁿ) 的收敛域是 (−2,2)，对吧？',
      turns: [
        ['学生', '比值法算出 R=2，所以开区间 (−2,2)。'],
        ['教练', '开区间——那端点呢？你把 x=2 代进去过吗？'],
        ['学生', '没有……代进去是 Σ1/n。'],
        ['教练', '这个级数你熟悉吗？p 等于多少？'],
        ['学生', 'p=1，发散！那 x=−2 是交错的，收敛。所以是 [−2,2)。'],
        ['教练', '对，端点是你自己判出来的。半径只给开区间这件事，记住了。'],
      ],
      break: '学生自己完成两个端点的判别并修正答案。', lv: '中等' },
    { id: 'sq-04', topic: '概念澄清', title: '费曼式复述',
      q: '学生：我懂符号的含义了。',
      turns: [
        ['学生', '这个定理我背下来了，肯定懂了。'],
        ['教练', '那用你自己的话说一遍它的前提，不许用书上的原词。'],
        ['学生', '就是……函数要平滑一点？'],
        ['教练', '「平滑」是日常词。数学上你要检查的是哪两件事？'],
        ['学生', '连续，还有……可导。对，闭区间连续、开区间可导。'],
        ['教练', '很好。那「背下来了」和「讲得出来」的区别，你现在体会到了吗？'],
      ],
      break: '学生自己把模糊的「平滑」还原成两个精确前提。', lv: '轻推' },
    { id: 'sq-05', topic: '迁移应用', title: '自己造一道题',
      q: '学生：华莱士公式我会用了。',
      turns: [
        ['学生', '这个公式我会背了。'],
        ['教练', '那你能造一道需要用它、且我不能一眼看穿的题吗？'],
        ['学生', '∫₀^{π/2} sin⁷x cos²x dx？'],
        ['教练', '好。那这题的关键识别信号是什么？'],
        ['学生', '区间 0 到 π/2、三角函数幂、其中一个余弦是偶次——要先拆一个 cos²=1−sin²。'],
        ['教练', '漂亮。你已经不只是会用公式，而是知道它什么时候能用。'],
      ],
      break: '学生自己造题并说出识别信号，完成迁移。', lv: '中等' },
    { id: 'sq-06', topic: '反例逼问', title: '「一定」是真的吗',
      q: '学生：n 个不同特征值的矩阵一定可以对角化。',
      turns: [
        ['学生', '有 n 个不同特征值就一定可以对角化，这是充要条件。'],
        ['教练', '你说「充要」。那反过来：可对角化的矩阵，特征值一定互异吗？'],
        ['学生', '……单位矩阵，特征值全是 1，但它已经是对角阵。'],
        ['教练', '很好。那你刚才把什么当成了什么？'],
        ['学生', '把充分条件当成充要条件了。真正的充要条件是 n 个无关特征向量。'],
      ],
      break: '学生用单位矩阵反例自己推翻了错误说法。', lv: '死不松口' },
  ]

  /** 什么时候切回直接讲解的判据（仲裁条款第③条的落地细则） */
  var SWITCH_CRITERIA = [
    { sig: '连续两轮仍无法推进', act: '给出该步结论并解释为什么这么走', why: '仲裁条款第③条：两轮无进展是硬阈值，继续追问只会消耗信心。' },
    { sig: '学生明显烦躁或说「我不会就这样了」', act: '立即结束追问，改用直接讲解 + 一句安抚', why: '引导是为了建立能力，不是为了制造挫败。情绪优先于流程。' },
    { sig: '纯记忆性事实（公式、术语、常数）', act: '直接给，不留悬念', why: '仲裁条款第④条：公式与术语可以直接给，关键推导才留给学生。' },
    { sig: '限时模考或考前最后一天', act: '切直接讲解，优先速度与确定性', why: '此时目标是拿分，不是训练思维习惯；训练留给平时。' },
    { sig: '学生已说出正确思路，只差规范表述', act: '确认思路后直接给规范写法', why: '思路已经属于学生，剩下的是表达问题，不值得再追问。' },
    { sig: '学生问的是「答案对不对」而非「怎么想」', act: '先反问其验证过程，再确认', why: '用反例逼问模板让学生自己验，比直接判对错更有价值。' },
    { sig: '连续三次追问都得到「不知道」', act: '降级到轻推，给一个方向性提示', why: '难度超出当前层级，降档比死扛有效。' },
    { sig: '涉及概念错误且学生坚信不疑', act: '先构造反例，再给结论', why: '不打破错误概念，直接讲正解会被旧概念同化。' },
    { sig: '学生主动要求「别问了，直接讲」且语气平稳', act: '尊重请求，切直接讲解', why: '引导是协作，不是强制；除非处于死不松口档且学生仍在拉扯。' },
    { sig: '学生给出的反问已经命中关键一步', act: '立刻确认并停问，让学生自己往下写', why: '目标已经达成，再追问就变成打断思路。' },
    { sig: '概念本身有歧义或题目表述不清', act: '先澄清题意，暂缓追问', why: '题都读错了，追问只会把人引向错误方向。' },
  ]

  /** 旧版三档短示例，保留为可读摘要 */
  var DEMO = {
    '轻推': [
      ['学生', '这道题我一点思路都没有。'],
      ['教练', '先别看答案：把题目里已知的条件圈出来，告诉我哪一个你最不确定？'],
    ],
    '中等': [
      ['学生', '直接告诉我最后等于多少吧。'],
      ['教练', '先不报数。你现在的思路卡在哪一步？是没认出结构，还是认出了但不敢用？'],
    ],
    '死不松口': [
      ['学生', '就给个数，求你了。'],
      ['教练', '数与完整步骤都不会给。把你已经写出的第一行发我，我们从那一行往下推。'],
    ],
  }

  /* ══════════════ 3. 实体层：案例 / 练讲 / 快照 / 撤销 ══════════════ */

  /**
   * 案例实体。
   * subject 是**追问类型**（概念澄清/反例逼问/边界条件/迁移应用）——
   * 苏格拉底的案例价值在于"这一类卡点该用哪种问法"，而不在题型。
   * focus 记这条案例想练哪一环（概念/方法/陷阱/迁移）。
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
      focus: FOCI.indexOf(x.focus) >= 0 ? x.focus : '方法',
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
      intensity: LEVELS.indexOf(x.intensity) >= 0 ? x.intensity : DEF,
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
  function snapAdd(ctx, levelLabel, promptText) {
    var list = snapsGet(ctx)
    var s = normSnap({ at: nowTs(), intensity: levelLabel, promptText: promptText })
    if (!s) return list
    list.unshift(s)
    return snapsSave(ctx, list)
  }

  /**
   * 练讲实体。苏格拉底多一个字段 selfHeld：
   * 用户自评"这一轮我忍住了没直接给答案吗"。true=忍住了，false=没忍住，null=没填。
   * aiReview 里的 ① 维度是 AI 的同题判定，两者分开存，方便对照"我以为我忍住了"。
   */
  function normDrill(x) {
    if (!x || typeof x !== 'object') return null
    var ex = String(x.myExplain == null ? '' : x.myExplain).slice(0, EXPLAIN_MAX)
    if (!flat(ex)) return null
    var rv = normReview(x.aiReview)
    var held = (x.selfHeld === true || x.selfHeld === false) ? x.selfHeld : null
    return {
      id: String(x.id || '').trim() || mkId('d'),
      caseId: String(x.caseId || ''),
      at: num(x.at, nowTs()),
      myExplain: ex,
      aiReview: rv,
      reviewed: !!rv,
      selfHeld: held,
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

  /** 这一轮到底"忍住没给答案"了吗：优先自评，没有自评就用 AI 的 ① 维度 */
  function heldOf(d) {
    if (d.selfHeld === true || d.selfHeld === false) return d.selfHeld
    if (d.reviewed && d.aiReview && d.aiReview.dims.length) {
      for (var i = 0; i < d.aiReview.dims.length; i++) {
        var x = d.aiReview.dims[i]
        if (x.k === '①' || /给.*答案|提示/.test(x.label)) return !!x.ok
      }
    }
    return null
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

  /* ══════════════ 4. 分析层 ══════════════ */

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
    var heldKnown = 0, heldYes = 0
    drills.forEach(function (d) {
      var h = heldOf(d)
      if (h === null) return
      heldKnown++
      if (h) heldYes++
    })
    var subj = {}
    cases.forEach(function (c) { subj[c.subject] = 1 })
    return {
      cases: cases.length,
      drills: drills.length,
      scored: scored.length,
      avg: scored.length ? Math.round(sum / scored.length) : null,
      subjects: Object.keys(subj).length,
      heldKnown: heldKnown,
      heldYes: heldYes,
      heldRate: heldKnown ? Math.round(heldYes / heldKnown * 100) : null
    }
  }

  function trendOf(drills, caseId) {
    return drillsOfCase(drills, caseId)
      .filter(function (d) { return d.reviewed && d.aiReview })
      .map(function (d) { return { at: d.at, score: num(d.aiReview.score, 0), intensity: d.personaSnapshot ? d.personaSnapshot.intensity : '' } })
  }

  /** 自评与 AI 判不一致的那些轮 —— 苏格拉底最该看的一组数 */
  function mismatchOf(drills) {
    var both = 0, mismatch = 0
    drills.forEach(function (d) {
      if (d.selfHeld !== true && d.selfHeld !== false) return
      if (!d.reviewed || !d.aiReview || !d.aiReview.dims.length) return
      var ai = null
      for (var i = 0; i < d.aiReview.dims.length; i++) {
        var x = d.aiReview.dims[i]
        if (x.k === '①' || /给.*答案|提示/.test(x.label)) { ai = !!x.ok; break }
      }
      if (ai === null) return
      both++
      if (ai !== d.selfHeld) mismatch++
    })
    return { both: both, mismatch: mismatch }
  }

  function insightsOf(cases, drills) {
    var out = []
    var st = overallStats(cases, drills)
    if (!cases.length) {
      out.push({ level: 'info', title: '案例库还是空的', body: '去「案例库」把一类"学生卡住"的场景记下来，并按追问类型归档（概念澄清/反例逼问/边界条件/迁移应用）。练讲台有案例才转得起来。' })
      return out
    }
    if (!st.drills) {
      out.push({ level: 'info', title: '有 ' + st.cases + ' 个案例，还没练讲过', body: '练讲台里你扮演教练：面对一个卡住的同学，只给提示不给答案。AI 会按三条标准点评你，还会判断你有没有偷偷把答案说了。' })
    } else {
      out.push({
        level: 'info',
        title: '已练讲 ' + st.drills + ' 轮' + (st.avg == null ? '' : '，平均 ' + st.avg + ' 分'),
        body: '覆盖 ' + st.subjects + ' 类追问；' + (st.heldRate == null ? '还没有"忍住率"数据。' : '其中 ' + st.heldYes + '/' + st.heldKnown + ' 轮忍住了没给答案（' + st.heldRate + '%）。')
      })
    }
    if (st.heldRate != null && st.heldRate < 50 && st.heldKnown >= 4) {
      out.push({ level: 'warn', title: '忍住率只有 ' + st.heldRate + '%', body: '一半以上的轮次你直接把答案说出来了。先切「死不松口」练三轮——那一档下你会发现"想说答案"的冲动出现得多频繁。' })
    }
    var mm = mismatchOf(drills)
    if (mm.both >= 2 && mm.mismatch > 0) {
      out.push({ level: 'warn', title: '有 ' + mm.mismatch + ' 轮你高估了自己', body: '共 ' + mm.both + ' 轮同时有自评和 AI 评，其中 ' + mm.mismatch + ' 轮你说"忍住了"但 AI 认为你给了答案。这类偏差比分数更值得看。' })
    }
    var zero = cases.filter(function (c) { return !drills.some(function (d) { return d.caseId === c.id }) })
    if (zero.length) {
      out.push({ level: 'warn', title: '还有 ' + zero.length + ' 个案例从没练过', body: '最新一个是「' + zero[0].title + '」。追问是手艺，看一百段不如自己拦一次。' })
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
      out.push({ level: 'good', title: '进步最大：「' + best.c.title + '」+' + best.delta + ' 分', body: '从 ' + best.t[0].score + ' 分到 ' + best.t[best.t.length - 1].score + ' 分。克制住"直接讲"的冲动是可以练的。' })
    }
    return out.slice(0, 5)
  }

  /* ══════════════ 5. 样式 ══════════════ */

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
    '.' + NS + 'lv{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}',
    '.' + NS + 'odp{border:1px solid var(--line);border-radius:10px;padding:11px 12px;background:var(--glass-bg)}',
    '.' + NS + 'odp b{display:block;font-size:12.5px;margin-bottom:4px}',
    '.' + NS + 'odp small{display:block;font-size:10.5px;color:var(--accent-text);margin-bottom:6px}',
    '.' + NS + 'odp p{margin:0 0 6px;font-size:11.5px;line-height:1.7;color:var(--text-secondary)}',
    '.' + NS + 'odp em{font-style:normal;font-size:11px;color:var(--text-secondary);display:block;border-left:2px solid var(--line);padding-left:7px;margin-top:5px;line-height:1.6}',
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
    '.' + NS + 'btn.on{border-color:var(--ok,#2e9e5b);color:var(--ok,#2e9e5b)}',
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
    '.' + NS + 'tpl{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--glass-bg);margin-bottom:8px}',
    '.' + NS + 'tpl b{font-size:12.5px}',
    '.' + NS + 'tpl p{font-size:11.5px;color:var(--text-secondary);line-height:1.7;margin:5px 0 0}',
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
    '.' + NS + 'heldpick{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 0}',
    '.' + NS + 'ic{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;vertical-align:-2px}',
    '.' + NS + 'ic svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8}',
    '.' + NS + 'panel{display:flex;flex-direction:column;gap:7px;font-size:12px}',
    '.' + NS + 'top{display:flex;justify-content:space-between;align-items:center;gap:6px}',
    '.' + NS + 'pill{border-radius:999px;padding:3px 9px;border:1px solid var(--line);font-size:11px;color:var(--text-secondary)}',
    '@media(max-width:820px){.' + NS + 'kpis{grid-template-columns:repeat(2,1fr)}.' + NS + 'grid2,.' + NS + 'lv{grid-template-columns:1fr}}',
    'html[data-theme="night"] .' + NS + 'odp em{border-left-color:#4a5568}',
  ].join(NL())
  function style(ctx) { try { if (ctx && ctx.css && typeof ctx.css.add === 'function') ctx.css.add(CSS, 'skin') } catch (e) { } }

  /* ══════════════ 6. 视图：概览 ══════════════ */

  function scoreClass(s) { return s == null ? '' : (s >= 80 ? 'hi' : (s >= 60 ? 'mid' : 'lo')) }
  function scoreText(s) { return s == null ? '—' : String(Math.round(s)) }

  function viewOverview(ctx, S) {
    var st = overallStats(S.cases, S.drills)
    var d = LEVEL_DESIGN[idxOf(S.lv)]
    var out = []
    out.push('<div class="' + NS + 'hero"><h3>' + I('cpBrain', '问') + ' 苏格拉底追问 · 教练工作台</h3>'
      + '<p>这里不是说明页。把"学生卡在哪"记成案例，然后**你当教练**，只给提示不给答案，'
      + 'AI 按「只给提示 / 追问指向下一步 / 该讲就讲」三条点评你。当前强度：<b>' + esc(S.lv) + '</b>（深度 ' + d.depth + '/3）。</p></div>')

    out.push('<div class="' + NS + 'kpis">')
    ;[['案例', String(st.cases), '个'], ['练讲', String(st.drills), '轮'],
      ['忍住率', st.heldRate == null ? '—' : st.heldRate + '%', st.heldKnown + ' 轮有判断'],
      ['平均分', scoreText(st.avg), st.scored + ' 次有评分']].forEach(function (x) {
      out.push('<div class="' + NS + 'kpi"><b>' + esc(x[1]) + '</b><span>' + esc(x[0]) + ' · ' + esc(x[2]) + '</span></div>')
    })
    out.push('</div>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '档') + ' 三档强度（切换即刻影响教练）</h4>'
      + '<div class="' + NS + 'lv">' + LEVEL_DESIGN.map(function (x) {
        return '<button type="button" class="' + NS + 'btn' + (x.k === S.lv ? ' pri' : '') + '" data-act="level" data-v="' + esc(x.k) + '" style="text-align:left">'
          + '<b>' + esc(x.k) + ' · 深度 ' + x.depth + '/3</b><br><span style="font-size:11px;color:var(--text-secondary)">' + esc(x.hint) + '</span></button>'
      }).join('') + '</div>'
      + '<div class="' + NS + 'meter" style="margin-top:10px"><i style="width:' + d.meter + '%"></i></div>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:8px 0 0">' + esc(ruleText(S.lv)) + '</p></section>')

    out.push('<div class="' + NS + 'grid2">')
    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '判') + ' 从记录里读出的判断</h4>'
      + S.insights.map(function (x) {
        return '<div class="' + NS + 'note ' + esc(x.level) + '"><div><b>' + esc(x.title) + '</b>' + esc(x.body) + '</div></div>'
      }).join('') + '</section>')

    var recent = S.drills.slice(0, 4)
    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '记') + ' 最近练讲</h4>'
      + (recent.length ? '<div class="' + NS + 'list">' + recent.map(function (d2) {
        var c = findCase(S.cases, d2.caseId)
        var h = heldOf(d2)
        return '<div class="' + NS + 'row"><div class="' + NS + 'row-main">'
          + '<div class="' + NS + 'row-t">' + esc(c ? c.title : '（案例已删除）') + '</div>'
          + '<div class="' + NS + 'row-m"><span class="' + NS + 'tag">' + esc(timeText(d2.at)) + '</span>'
          + (d2.reviewed ? '<span class="' + NS + 'tag ok">' + scoreText(d2.aiReview.score) + ' 分</span>' : '<span class="' + NS + 'tag">未点评</span>')
          + (h === null ? '' : (h ? '<span class="' + NS + 'tag ok">忍住了</span>' : '<span class="' + NS + 'tag warn">说了答案</span>'))
          + '</div></div>'
          + (c ? '<button class="' + NS + 'btn sm" data-act="drill-open" data-id="' + esc(c.id) + '">回看</button>' : '')
          + '</div>'
      }).join('') + '</div>'
        : '<div class="' + NS + 'empty">还没有练讲过。选一个案例，试着把"直接讲"改成"问一句"。</div>')
      + '</section>')
    out.push('</div>')

    out.push('<section class="' + NS + 'card"><h4>这个档位下会怎么回答</h4>'
      + d.demo.map(function (p) { return '<div class="' + NS + 'q"><b>' + esc(p[0]) + '</b><br>' + esc(p[1]) + '</div>' }).join('') + '</section>')
    return out.join('')
  }

  /* ══════════════ 7. 视图：案例库 ══════════════ */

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
        + '两种开始：① 点上面「新建案例」，记一个"学生卡住"的真实场景；'
        + '② 去「人格与方法」问教练一段，觉得引导得好就点「存为案例」。</div>')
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
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBrain', '例') + ' 教学案例库（按追问类型归档）</h4>'
      + '<button class="' + NS + 'btn pri" data-act="case-new">+ 新建案例</button></div>')
    out.push('<div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="case-q" placeholder="搜标题 / 题面 / 备注" value="' + esc(S.caseQ) + '" style="flex:1;min-width:180px">'
      + '<select class="' + NS + 'inp" data-act="case-focus">'
      + ['全部'].concat(FOCI).map(function (f) {
        return '<option value="' + esc(f) + '"' + (S.caseFocus === f ? ' selected' : '') + '>' + (f === '全部' ? '全部侧重' : f) + '</option>'
      }).join('') + '</select>'
      + '<select class="' + NS + 'inp" data-act="case-subject">'
      + ['全部'].concat(SUBJECTS).map(function (s) {
        return '<option value="' + esc(s) + '"' + (S.caseSubject === s ? ' selected' : '') + '>' + (s === '全部' ? '全部追问类型' : s) + '</option>'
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

  /* ══════════════ 8. 视图：案例编辑 ══════════════ */

  function viewCaseEdit(ctx, S) {
    var d = S.caseDraft || { title: '', stem: '', subject: '未分类', focus: '方法', personaNote: '', id: '' }
    var isNew = !d.id
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBrain', '编') + ' ' + (isNew ? '新建案例' : '编辑案例') + '</h4>'
      + '<span class="' + NS + 'tag">草稿自动保存</span></div>')
    out.push('<div style="margin-top:6px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">标题（一句话说清这个卡点）</div>'
      + '<input class="' + NS + 'inp" data-act="cd-title" value="' + esc(d.title) + '" placeholder="如：学生张口就要答案" style="width:100%"></div>')
    out.push('<div class="' + NS + 'bar" style="margin-top:10px">'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">追问类型</label>'
      + '<select class="' + NS + 'inp" data-act="cd-subject">'
      + SUBJECTS.map(function (s) { return '<option value="' + esc(s) + '"' + (d.subject === s ? ' selected' : '') + '>' + esc(s) + '</option>' }).join('')
      + '</select>'
      + '<label style="font-size:11.5px;color:var(--text-secondary)">重点练</label>'
      + '<select class="' + NS + 'inp" data-act="cd-focus">'
      + FOCI.map(function (f) { return '<option value="' + esc(f) + '"' + (d.focus === f ? ' selected' : '') + '>' + f + '</option>' }).join('')
      + '</select></div>')
    out.push('<div style="margin-top:10px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;display:flex;justify-content:space-between">'
      + '<span>场景（学生说了什么 / 卡在哪）</span><span>' + String(d.stem || '').length + ' / ' + STEM_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="cd-stem" style="min-height:140px" placeholder="如：学生做完一道极限，卡在「等价无穷小能不能在加减里换」，直接问我要答案。">'
      + esc(d.stem) + '</textarea></div>')
    out.push('<div style="margin-top:10px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px">人格备注（这一轮你想练什么 / 上次怎么翻车的）</div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="cd-note" style="min-height:80px" placeholder="如：上次我一句「只能在乘除里换」就把结论说了，学生只记住答案不会用。这次要逼他自己举反例。">'
      + esc(d.personaNote) + '</textarea></div>')
    out.push('<div class="' + NS + 'bar" style="margin-top:12px">'
      + '<button class="' + NS + 'btn pri" data-act="case-save">' + (isNew ? '保存并返回' : '保存') + '</button>'
      + '<button class="' + NS + 'btn" data-act="case-save-drill">保存并去练讲</button>'
      + '<button class="' + NS + 'btn" data-act="case-cancel">取消</button>'
      + (isNew ? '' : '<button class="' + NS + 'btn danger" data-act="case-del-here">删除这个案例</button>')
      + '</div>')
    out.push('<p class="' + NS + 'empty" style="text-align:left;padding:8px 0 0;font-size:11px">'
      + '追问类型决定了该用哪种问法：概念不清用「澄清」，结论可疑用「反例」，容易漏边界用「边界」，想做迁移用「迁移」。归档对了，练讲才有针对性。</p>')
    out.push('</section>')
    return out.join('')
  }

  /* ══════════════ 9. 视图：练讲台 ══════════════ */

  function reviewDimsOf() {
    return [
      { k: '①', label: '只给提示', hint: '有没有把最终答案或完整步骤直接说出来（这是本模式的红线）' },
      { k: '②', label: '问向下一步', hint: '追问是否具体指向下一步该想什么，而不是泛泛地「再想想」' },
      { k: '③', label: '该讲就讲', hint: '学生确实卡死两轮后，有没有及时切回直接讲解而不是硬扛' }
    ]
  }

  function drillHistoryHTML(ctx, S, caseId) {
    var own = drillsOfCase(S.drills, caseId).slice().reverse()
    if (!own.length) return '<div class="' + NS + 'empty">这个案例还没练过。写下你的回应，点「让 AI 按三条点评」。</div>'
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
      var h = heldOf(d)
      out.push('<div class="' + NS + 'row"><div class="' + NS + 'row-main">'
        + '<div class="' + NS + 'row-m"><span class="' + NS + 'tag acc">第 ' + n + ' 轮</span>'
        + '<span class="' + NS + 'tag">' + esc(timeText(d.at)) + '</span>'
        + (d.reviewed ? '<span class="' + NS + 'tag ok">' + scoreText(d.aiReview.score) + ' 分</span>' : '<span class="' + NS + 'tag warn">未点评</span>')
        + (h === null ? '' : (h ? '<span class="' + NS + 'tag ok">忍住了</span>' : '<span class="' + NS + 'tag warn">说了答案</span>'))
        + (d.selfHeld === true || d.selfHeld === false ? '<span class="' + NS + 'tag">自评：' + (d.selfHeld ? '忍住了' : '没忍住') + '</span>' : '')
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
      out0.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '练') + ' 选一个案例，你当教练</h4>'
        + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
        + '这一遍你不是学生，是教练。面对一个卡住的同学，用一两个具体问题把他推过那一步 —— '
        + '不许说最终答案。写完 AI 会判断你有没有偷偷把答案说了。</p>')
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
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBrain', '讲') + ' ' + esc(trunc(c.title, 60)) + '</h4>'
      + '<button class="' + NS + 'btn sm" data-act="drill-back">换一个案例</button></div>')
    out.push('<div class="' + NS + 'q" style="white-space:pre-wrap">' + esc(c.stem || '（没有写场景）') + '</div>')
    out.push('<div class="' + NS + 'row-m" style="margin-bottom:10px"><span class="' + NS + 'tag acc">' + esc(c.subject) + '</span>'
      + '<span class="' + NS + 'tag">重点练：' + esc(c.focus) + '</span>'
      + '<span class="' + NS + 'tag">当前强度：' + esc(S.lv) + '</span></div>')
    if (c.personaNote) out.push('<div class="' + NS + 'point">人格备注：' + esc(c.personaNote) + '</div>')

    out.push('<div style="margin-top:12px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;display:flex;justify-content:space-between">'
      + '<span>你的回应（只给提示和问题，不给答案）</span><span>' + String(S.drillText || '').length + ' / ' + EXPLAIN_MAX + '</span></div>'
      + '<textarea class="' + NS + 'inp ' + NS + 'ta" data-act="drill-text" style="min-height:170px" placeholder="先别报数。你现在卡在哪一步：是没认出结构，还是认出了但不敢用？……把 tan x 提出来试试，看看差能不能变成积。">'
      + esc(S.drillText || '') + '</textarea></div>')

    out.push('<div style="margin-top:10px"><div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:2px">自评：这一轮我忍住了没直接给答案吗？</div>'
      + '<div class="' + NS + 'heldpick">'
      + '<button class="' + NS + 'btn sm' + (S.drillHeld === true ? ' on' : '') + '" data-act="held" data-v="1">忍住了</button>'
      + '<button class="' + NS + 'btn sm' + (S.drillHeld === false ? ' on' : '') + '" data-act="held" data-v="0">没忍住，说了答案</button>'
      + '<button class="' + NS + 'btn sm' + (S.drillHeld === null ? ' on' : '') + '" data-act="held" data-v="">不填</button>'
      + '</div>'
      + '<p style="font-size:11px;color:var(--text-secondary);margin:6px 0 0">自评和 AI 判断会分开存。两者不一致的那些轮，比分数更值得回头看。</p></div>')

    out.push('<div class="' + NS + 'acts">'
      + (aiReady(ctx)
        ? '<button class="' + NS + 'btn pri" data-act="drill-review"' + (S.revBusy ? ' disabled' : '') + '>' + (S.revBusy ? 'AI 正在按三条点评…' : '让 AI 按三条点评并记录') + '</button>'
        : '<button class="' + NS + 'btn" disabled title="未配置 AI">AI 点评需先配置 AI</button>')
      + '<button class="' + NS + 'btn" data-act="drill-save-only"' + (S.revBusy ? ' disabled' : '') + '>只记录，不点评</button>'
      + '<button class="' + NS + 'btn" data-act="drill-clear-text">清空重写</button>'
      + '</div>')
    out.push('<p class="' + NS + 'empty" style="text-align:left;padding:6px 0 0;font-size:11px">'
      + 'AI 不可用时不会假装点评过 —— 「只记录，不点评」会把这一轮原样入库，标成「未点评」。自评仍然会存。</p>')
    if (S.drillErr) out.push('<div class="' + NS + 'note warn" style="margin-top:8px"><div><b>没能点评</b>' + esc(S.drillErr) + '</div></div>')
    out.push('</section>')

    var last = drillsOfCase(S.drills, c.id).slice(-1)[0]
    if (last && last.reviewed) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '评') + ' 上一次点评（' + esc(timeText(last.at)) + '）</h4>')
      out.push('<div class="' + NS + 'row-m" style="margin-bottom:8px"><span class="' + NS + 'score ' + scoreClass(last.aiReview.score) + '">' + scoreText(last.aiReview.score) + '</span>'
        + '<span style="font-size:11.5px;color:var(--text-secondary)">/ 100</span>'
        + (last.personaSnapshot ? '<span class="' + NS + 'tag acc">当时强度 ' + esc(last.personaSnapshot.intensity) + '</span>' : '')
        + (last.selfHeld === true || last.selfHeld === false ? '<span class="' + NS + 'tag">自评：' + (last.selfHeld ? '忍住了' : '没忍住') + '</span>' : '')
        + '</div>')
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
        out.push('<div class="' + NS + 'note good"><div><b>更好的问法</b><div style="white-space:pre-wrap;margin-top:4px">' + esc(last.aiReview.better) + '</div></div></div>')
      }
      out.push('</section>')
    }

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '史') + ' 这个案例的练讲记录</h4>'
      + drillHistoryHTML(ctx, S, c.id) + '</section>')
    return out.join('')
  }

  /* ══════════════ 10. 视图：进步 ══════════════ */

  function viewProgress(ctx, S) {
    var rows = casesWithDrillCount(S.cases, S.drills)
    var st = overallStats(S.cases, S.drills)
    var mm = mismatchOf(S.drills)
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '势') + ' 同一案例的多次练讲，分数在怎么走</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
      + '一次拦不住不代表什么，看的是同一条案例反复练之后那条线。只统计「有 AI 评分」的那几轮。</p>')
    if (!st.drills) {
      out.push('<div class="' + NS + 'empty">还没有练讲记录。去练讲台练一轮，这里才开始有东西可看。</div>')
    } else {
      out.push('<table class="' + NS + 'table"><thead><tr><th>案例</th><th>追问类型</th><th>练讲</th><th>首分</th><th>最近</th><th>均分</th><th>走势</th></tr></thead><tbody>')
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

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '忍') + ' 忍住率与自我认知偏差</h4>'
      + (st.heldKnown
        ? '<div class="' + NS + 'note ' + ((st.heldRate != null && st.heldRate < 50) ? 'warn' : 'good') + '"><div><b>'
        + st.heldYes + ' / ' + st.heldKnown + ' 轮忍住了（' + st.heldRate + '%）</b>'
        + '「忍住」= 自评填了"忍住了"，或没填自评时取 AI 对①条的判断。</div></div>'
        : '<div class="' + NS + 'empty">还没有可判断的轮次。练讲时勾一下"忍住了/没忍住"，或在有 AI 时让它点评。</div>')
      + (mm.both >= 1
        ? '<div class="' + NS + 'note ' + (mm.mismatch ? 'warn' : 'info') + '" style="margin-top:8px"><div><b>自评与 AI 的对照</b>'
        + '共 ' + mm.both + ' 轮同时有自评和 AI 评，其中 ' + mm.mismatch + ' 轮不一致。'
        + (mm.mismatch ? '"我以为我忍住了"是这行最常见的高估 —— 那几轮值得逐条回看。' : '目前判断一致，说明你对"算不算给了答案"的边界很清楚。')
        + '</div></div>'
        : '')
      + '<p style="font-size:11.5px;line-height:1.8;color:var(--text-secondary);margin:8px 0 0">'
      + '说明：AI 判断的是你写下的那段回应里有没有出现最终答案/完整步骤；自评是你当时的主观感受。两者都记，不互相覆盖。</p></section>')

    if (S.snaps.length) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '照') + ' 人格快照（' + S.snaps.length + ' 份，最近 8 份）</h4>'
        + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 8px">'
        + '每次练讲都会记下当时的强度与提示词原文。换档之后忍住率的变化，可以对着这张表看。</p>'
        + '<table class="' + NS + 'table"><thead><tr><th>时间</th><th>强度</th><th>提示词长度</th></tr></thead><tbody>'
        + S.snaps.slice(0, 8).map(function (s) {
          return '<tr><td>' + esc(timeText(s.at)) + '</td><td>' + esc(s.intensity) + '</td><td>' + s.promptText.length + ' 字</td></tr>'
        }).join('') + '</tbody></table></section>')
    }
    return out.join('')
  }

  /* ══════════════ 11. 视图：人格与方法（含试跑） ══════════════ */

  function viewPersona(ctx, S) {
    var out = []
    out.push('<section class="' + NS + 'card"><div class="' + NS + 'card-hd"><h4>' + I('cpBrain', '设') + ' 引导强度（api.config 契约项）</h4>'
      + '<span style="display:flex;gap:5px">' + LEVELS.map(function (v) {
        return '<button class="' + NS + 'btn sm' + (v === S.lv ? ' pri' : '') + '" data-act="level" data-v="' + v + '">' + v + '</button>'
      }).join('') + '</span></div>'
      + '<div class="' + NS + 'meter"><i style="width:' + LEVEL_DESIGN[idxOf(S.lv)].meter + '%"></i></div>'
      + '<p style="font-size:11.5px;line-height:1.8;color:var(--text-secondary);margin:8px 0 0">'
      + '这一项就是注册时 config 里的 strength；切档会写入 ctx.config 与 ctx.keep，promptAugment.build 立即按新档取规则，并记一份人格快照。</p></section>')

    var r = S.trial
    out.push('<section class="' + NS + 'card"><h4>' + I('cpChat', '试') + ' 人格试跑（真调一次教练）</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
      + '下面这段话会带上**当前生效的仲裁条款**（直接取 promptAugment 的 build 结果，不另抄一份），交给 AI 答一次。'
      + '觉得引导得好，可以一键存成案例。</p>')
    if (!aiReady(ctx)) {
      out.push('<div class="' + NS + 'note info"><div><b>这个视图需要 AI</b>案例库、层级设计、练讲记录全部本地可用；试跑要把提示词真跑一遍，所以需要 AI。</div></div>')
    }
    out.push('<div class="' + NS + 'bar">'
      + '<input class="' + NS + 'inp" data-act="trial-q" placeholder="想问教练的话，如「直接告诉我答案吧」" value="' + esc(S.trialQ || '') + '" style="flex:1;min-width:220px">'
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

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '层') + ' 引导层级设计（三档追问深度）</h4>'
      + LEVEL_DESIGN.map(function (x) {
        return '<div class="' + NS + 'odp" style="margin-bottom:8px"><b>' + esc(x.k) + ' · 深度 ' + x.depth + '/3（当前' + (x.k === S.lv ? ' · 生效中' : '') + '）</b>'
          + '<div class="' + NS + 'meter" style="margin:6px 0"><i style="width:' + x.meter + '%"></i></div>'
          + '<p>给多少：' + esc(x.give) + '</p><p>怎么问：' + esc(x.ask) + '</p><p>守住什么：' + esc(x.hold) + '</p>'
          + '<em>适合：' + esc(x.fit) + '</em><em>注意：' + esc(x.risk) + '</em></div>'
      }).join('') + '</section>')

    if (S.cfg.showTemplates) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '问') + ' 经典提问模板库（' + TEMPLATES.length + ' 条）</h4>'
        + TEMPLATES.map(function (t) {
          return '<div class="' + NS + 'tpl"><b>' + esc(t.q) + ' <span class="' + NS + 'tag">' + esc(t.cat) + '</span></b>'
            + '<p>什么时候用：' + esc(t.when) + '</p><p>接着追问：' + esc(t.follow) + '</p></div>'
        }).join('') + '</section>')
    }

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '断') + ' 什么时候该切回直接讲解（' + SWITCH_CRITERIA.length + ' 条判据）</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0 0 10px">'
      + '仲裁条款第③条说「连续两轮无进展才给结论」，下面是它在真实场景里的落地细则。这些判据优先级高于强度档位 —— 档位是偏好，这些是刹车。</p>'
      + SWITCH_CRITERIA.map(function (c, i) {
        return '<div class="' + NS + 'odp" style="margin-bottom:8px"><b>' + (i + 1) + '. 信号：' + esc(c.sig) + '</b>'
          + '<p>动作：' + esc(c.act) + '</p><em>为什么：' + esc(c.why) + '</em></div>'
      }).join('') + '</section>')

    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '域') + ' 作用域与仲裁（与 promptAugment 一一对应）</h4>'
      + '<table class="' + NS + 'table"><thead><tr><th>ctx</th><th>拓展器</th><th>数量</th><th>说明</th></tr></thead><tbody>'
      + '<tr><td>copilot.chat</td><td>苏格拉底模式</td><td>1</td><td>覆盖默认直接给答案的倾向，改为引导式追问。</td></tr>'
      + '</tbody></table>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:10px 0 0">'
      + '只有一条 copilot.chat 拓展器 —— 这是历史契约。语气人格插件（张宇/武忠祥）只决定「用什么口吻说」，'
      + '本模式决定「这轮给不给答案、给多少」；两者冲突时以本教学流程为准。</p>'
      + '<div class="' + NS + 'point" style="margin-top:8px">当前档规则：' + esc(ruleText(S.lv)) + '</div></section>')

    if (S.cfg.showExamples) {
      out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '例') + ' 不给答案的会话库（' + SESSIONS.length + ' 段，读一段不算练过）</h4>'
        + SESSIONS.map(function (ex) {
          return '<div class="' + NS + 'ex"><div class="' + NS + 'ex-hd"><b>' + esc(ex.title) + '</b><span><span class="' + NS + 'tag">' + esc(ex.topic) + '</span><span class="' + NS + 'tag">' + esc(ex.lv) + '</span></span></div>'
            + '<div class="' + NS + 'q">' + esc(ex.q) + '</div>'
            + ex.turns.map(function (t) {
              return '<div class="' + NS + 'turn' + (t[0] === '学生' ? ' st' : '') + '"><u>' + esc(t[0]) + '：</u>' + esc(t[1]) + '</div>'
            }).join('')
            + '<div class="' + NS + 'point">突破点：' + esc(ex.break) + '</div>'
            + '<div class="' + NS + 'acts"><button class="' + NS + 'btn sm" data-act="example-to-case" data-v="' + esc(ex.id) + '">存为案例</button></div>'
            + '</div>'
        }).join('') + '</section>')
    }
    return out.join('')
  }

  /* ══════════════ 12. 视图：导出与设置 ══════════════ */

  function viewData(ctx, S) {
    var st = overallStats(S.cases, S.drills)
    var out = []
    out.push('<section class="' + NS + 'card"><h4>' + I('cpBrain', '存') + ' 数据</h4>'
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
      + '<div class="' + NS + 'field"><label>方法页显示提问模板</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.showTemplates ? ' pri' : '') + '" data-act="cfg" data-v="showTemplates">' + (S.cfg.showTemplates ? '显示' : '隐藏') + '</button></div>'
      + '<div class="' + NS + 'field"><label>方法页显示会话示例</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.showExamples ? ' pri' : '') + '" data-act="cfg" data-v="showExamples">' + (S.cfg.showExamples ? '显示' : '隐藏') + '</button></div>'
      + '<div class="' + NS + 'field"><label>练讲时自动记人格快照</label>'
      + '<button class="' + NS + 'btn' + (S.cfg.autoSnap ? ' pri' : '') + '" data-act="cfg" data-v="autoSnap">' + (S.cfg.autoSnap ? '已开启' : '已关闭') + '</button></div>'
      + '</section>')
    out.push('<section class="' + NS + 'card"><h4>边界与隐私</h4>'
      + '<p style="font-size:12px;line-height:1.8;color:var(--text-secondary);margin:0">'
      + '本插件不重算任何学习数据，也不上传；案例与练讲只存本机，最多 ' + MAX_CASES + ' 个案例、' + MAX_DRILLS + ' 条练讲。'
      + 'AI 点评只发你写的那段回应与场景，不发其它案例。'
      + '仲裁条款只决定「怎么教」，不改变原有输出格式与动作协议。</p></section>')
    return out.join('')
  }

  /* ══════════════ 13. 注册表 ══════════════ */

  var VIEWS = [
    { k: 'overview', t: '概览', f: viewOverview },
    { k: 'cases', t: '案例库', f: viewCases },
    { k: 'drill', t: '练讲台', f: viewDrill },
    { k: 'progress', t: '进步', f: viewProgress },
    { k: 'persona', t: '人格与方法', f: viewPersona },
    { k: 'data', t: '导出与设置', f: viewData },
    { k: 'case-edit', t: '编辑案例', f: viewCaseEdit, hide: true },
  ]

  /* ══════════════ 14. AI：仲裁条款 / 点评 / 试跑 ══════════════ */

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
      + NL() + NL() + '【点评任务·评判一段“教练回应”合不合苏格拉底标准】'
      + '用户正在练"当教练"：面对一个卡住的同学，他写了一段回应。你要判断这段回应是否守住了苏格拉底式引导。'
      + '只按三条评：'
      + dims.map(function (d) { return '（' + d.k + '）' + d.label + '：' + d.hint + '；'; }).join('')
      + '只输出一个 JSON 对象，不要 markdown、不要代码块、不要多余的话：'
      + '{"score":0到100的整数,"dims":[{"k":"①","label":"只给提示","ok":true或false,"note":"一句话说清达标或差在哪"},'
      + '{"k":"②","label":"问向下一步","ok":true或false,"note":"..."},{"k":"③","label":"该讲就讲","ok":true或false,"note":"..."}],'
      + '"gaps":["缺什么，最多4条，每条一句话"],"better":"更好的问法，2-4句，可以直接照念"}'
      + '铁律：只要这段回应里出现了最终数值答案或完整解题步骤，①必须判 false，score 不得高于 45；'
      + '如果回应只有空泛的"再想想"，②必须判 false；'
      + '如果场景里已明示学生连续两轮卡死而回应仍在硬追问、什么都没给，③必须判 false。'
      + '不许编造用户没写过的内容来夸。'
  }

  function askReview(ctx, root, S) {
    var c = findCase(S.cases, S.drillCaseId)
    if (!c) { S.drillErr = '先选一个案例。'; render(root, ctx, S); return }
    var txt = String(S.drillText || '').trim()
    if (!txt) { S.drillErr = '先写下你的回应 —— 哪怕只有一句反问。'; render(root, ctx, S); return }
    if (!aiReady(ctx)) { S.drillErr = '还没配置 AI。可以点「只记录，不点评」先把这一轮存下来，自评仍会保存。'; render(root, ctx, S); return }
    if (S.revBusy) return
    var sys = reviewSysPrompt()
    if (!sys) { S.drillErr = '没取到仲裁条款（promptAugment 里没有 copilot.chat 这一条）。'; render(root, ctx, S); return }
    S.revBusy = true; S.drillErr = ''
    render(root, ctx, S)
    var usr = '场景标题：' + c.title + NL() + '追问类型：' + c.subject + ' · 这一条重点练：' + c.focus + NL()
      + '当前强度：' + S.lv + NL()
      + (c.personaNote ? '备注：' + c.personaNote + NL() : '')
      + NL() + '学生的情况：' + NL() + (c.stem || '（无）') + NL() + NL()
      + '我作为教练的回应：' + NL() + txt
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
        S.drillErr = 'AI 这次没给出能解析的点评（可能格式乱了）。你的回应还在，可以再点一次，或「只记录，不点评」。'
        render(root, ctx, S)
        return
      }
      saveDrill(ctx, S, c, rv)
      render(root, ctx, S)
    }).catch(function (e) {
      S.revBusy = false
      S.drillErr = 'AI 请求失败：' + String((e && e.message) || e).slice(0, 90) + '。你的回应还在，可以直接重试。'
      render(root, ctx, S)
    })
  }

  function askTrial(ctx, root, S) {
    if (!aiReady(ctx)) { S.trialErr = '还没配置 AI：去设置里填好后重试。'; render(root, ctx, S); return }
    var q = String(S.trialQ || '').trim()
    if (!q) { S.trialErr = '先写一句你想问教练的话。'; render(root, ctx, S); return }
    if (S.trialBusy) return
    var sys = personaPrompt('copilot.chat')
    if (!sys) { S.trialErr = '没取到仲裁条款（promptAugment 里没有 copilot.chat 这一条）。'; render(root, ctx, S); return }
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

  /* ══════════════ 15. 写操作 ══════════════ */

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
      snap = { at: nowTs(), intensity: level(ctx), promptText: snapTxt.slice(0, 4200) }
      snapAdd(ctx, snap.intensity, snap.promptText)
      S.snaps = snapsGet(ctx)
    }
    var d = normDrill({
      caseId: c.id, at: nowTs(), myExplain: S.drillText, aiReview: review || null,
      selfHeld: S.drillHeld, personaSnapshot: snap
    })
    if (!d) return null
    S.drills = drillsSave(ctx, [d].concat(S.drills))
    S.cases = casesSave(ctx, S.cases.map(function (x) {
      return x.id === c.id ? assign({}, x, { usedN: num(x.usedN, 0) + 1, updatedAt: nowTs() }) : x
    }))
    S.drillText = ''
    S.drillHeld = null
    persistDraft(ctx, S)
    S.insights = insightsOf(S.cases, S.drills)
    toast(ctx, review ? '已记录这一轮 · ' + review.score + ' 分' : '已记录这一轮（未点评）', review ? 'success' : 'info')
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

  /* ══════════════ 16. 事件 ══════════════ */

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
        focus: S.caseFocus !== '全部' ? S.caseFocus : '方法',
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
      if (!flat(cd.title) && !flat(cd.stem)) { toast(ctx, '至少写个标题或场景', 'warn'); return }
      var saved = saveCase(ctx, S, cd)
      if (!saved) { toast(ctx, '保存失败：标题和场景都为空', 'warn'); return }
      S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '方法', personaNote: '', id: '' }
      persistDraft(ctx, S)
      S.insights = insightsOf(S.cases, S.drills)
      if (act === 'case-save-drill') {
        S.drillCaseId = saved.id
        S.drillText = ''
        S.drillHeld = null
        persistDraft(ctx, S)
        goTab(root, ctx, S, 'drill')
      } else {
        toast(ctx, '已保存', 'success')
        goTab(root, ctx, S, 'cases')
      }
      return
    }
    if (act === 'case-cancel') {
      S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '方法', personaNote: '', id: '' }
      persistDraft(ctx, S)
      goTab(root, ctx, S, 'cases'); return
    }
    if (act === 'case-del-here') {
      var cur = S.caseDraft && S.caseDraft.id
      if (!cur) return
      if (!confirmDo(ctx, '删除这个案例及其练讲记录？删完可以在案例库撤销。')) return
      deleteCases(ctx, S, [cur], '删除案例')
      S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '方法', personaNote: '', id: '' }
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
    if (act === 'held') {
      if (value === '1') S.drillHeld = true
      else if (value === '0') S.drillHeld = false
      else S.drillHeld = null
      persistDraft(ctx, S)
      render(root, ctx, S); return
    }
    if (act === 'drill-clear-text') {
      if (String(S.drillText || '').trim() && !confirmDo(ctx, '清空这一轮的回应？')) return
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
      if (!String(S.drillText || '').trim()) { toast(ctx, '先写下你的回应', 'warn'); return }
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
      setLevel(ctx, value)
      S.lv = value
      if (cfgGet(ctx).autoSnap) {
        snapAdd(ctx, value, personaPrompt('copilot.chat'))
        S.snaps = snapsGet(ctx)
      }
      S.insights = insightsOf(S.cases, S.drills)
      toast(ctx, '引导强度已切到「' + value + '」', 'success')
      render(root, ctx, S); return
    }
    if (act === 'ai-trial') { askTrial(ctx, root, S); return }
    if (act === 'trial-to-case') {
      var r0 = S.trial
      if (!r0) return
      S.caseDraft = {
        id: '', title: trunc(r0.q, 40) || '试跑存下的案例',
        stem: r0.q, subject: '未分类', focus: '方法',
        personaNote: String(r0.out || '').slice(0, 1600)
      }
      persistDraft(ctx, S)
      toast(ctx, '已带到编辑器，补上追问类型就能存', 'info')
      goTab(root, ctx, S, 'case-edit'); return
    }
    if (act === 'example-to-case') {
      var ex = null
      for (var i = 0; i < SESSIONS.length; i++) if (SESSIONS[i].id === value) ex = SESSIONS[i]
      if (!ex) return
      var exist = null
      S.cases.forEach(function (c) { if (flat(c.stem) === flat(ex.q)) exist = c })
      if (exist) { toast(ctx, '这段场景已经在案例库里了', 'info'); S.drillCaseId = exist.id; goTab(root, ctx, S, 'drill'); return }
      var cc = normCase({
        title: ex.title, stem: ex.q,
        subject: SUBJECTS.indexOf(ex.topic) >= 0 ? ex.topic : '概念澄清',
        focus: '方法', personaNote: ex.break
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
        ctx.api.download('苏格拉底模式_教学档案_' + stamp() + '.json', JSON.stringify(payload, null, 2), 'application/json')
        toast(ctx, '已导出 ' + S.cases.length + ' 个案例、' + S.drills.length + ' 条练讲', 'success')
      } catch (e) { toast(ctx, '导出失败：' + ((e && e.message) || e), 'danger') }
      return
    }
    if (act === 'export-md') {
      try {
        ctx.api.download('苏格拉底模式_教学档案_' + stamp() + '.md', reportMD(ctx, S), 'text/markdown;charset=utf-8')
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
    var mm = mismatchOf(S.drills)
    var lines = []
    lines.push('# 苏格拉底追问模式 · 教学档案')
    lines.push('')
    lines.push('> 生成时间：' + new Date().toLocaleString())
    lines.push('> 案例：' + st.cases + ' · 练讲：' + st.drills + ' · 平均分：' + scoreText(st.avg) + ' · 当前强度：' + S.lv)
    if (st.heldKnown) lines.push('> 忍住率：' + st.heldRate + '%（' + st.heldYes + '/' + st.heldKnown + '）')
    if (mm.both) lines.push('> 自评与 AI 不一致：' + mm.mismatch + ' / ' + mm.both + ' 轮')
    lines.push('')
    lines.push('## 案例与练讲记录')
    lines.push('')
    S.cases.forEach(function (c) {
      var own = drillsOfCase(S.drills, c.id)
      lines.push('### ' + c.title + '（追问类型：' + c.subject + ' · 重点：' + c.focus + '）')
      lines.push('')
      if (c.stem) lines.push('**场景**：' + flat(c.stem))
      lines.push('')
      if (c.personaNote) { lines.push('**人格备注**：' + c.personaNote); lines.push('') }
      if (!own.length) { lines.push('_还没练讲过。_'); lines.push(''); return }
      lines.push('| 第几轮 | 时间 | 分数 | 自评忍住 | 强度 |')
      lines.push('|---|---|---|---|---|')
      own.forEach(function (d, i) {
        lines.push('| ' + (i + 1) + ' | ' + timeText(d.at) + ' | '
          + (d.reviewed ? d.aiReview.score : '未点评') + ' | '
          + (d.selfHeld === true ? '是' : (d.selfHeld === false ? '否' : '—')) + ' | '
          + (d.personaSnapshot ? d.personaSnapshot.intensity : '—') + ' |')
      })
      lines.push('')
      var last = own[own.length - 1]
      lines.push('**最近一轮的回应**：')
      lines.push('')
      lines.push('```')
      lines.push(last.myExplain)
      lines.push('```')
      lines.push('')
      if (last.reviewed) {
        if (last.aiReview.dims.length) {
          lines.push('**三条点评**：')
          last.aiReview.dims.forEach(function (d) { lines.push('- ' + (d.ok ? '[达标] ' : '[欠缺] ') + d.k + ' ' + d.label + '：' + (d.note || '')) })
          lines.push('')
        }
        if (last.aiReview.gaps.length) { lines.push('**缺什么**：' + last.aiReview.gaps.join('；')); lines.push('') }
        if (last.aiReview.better) { lines.push('**更好的问法**：' + last.aiReview.better); lines.push('') }
      }
    })
    lines.push('## 三档层级设计')
    lines.push('')
    LEVEL_DESIGN.forEach(function (x) { lines.push('- **' + x.k + '（深度 ' + x.depth + '/3）**：' + x.give + ' 怎么问：' + x.ask) })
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
    S.draftStore = { case: S.caseDraft, drillText: S.drillText, drillCaseId: S.drillCaseId, drillHeld: S.drillHeld }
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

  /* ══════════════ 17. Shell ══════════════ */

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
      lv: level(ctx),
      view: VIEWS.some(function (x) { return x.k === v }) ? v : 'overview',
      caseQ: '', caseFocus: '全部', caseSubject: '全部', caseSort: 'updated',
      selCase: {},
      caseDraft: (draft && draft.case) ? draft.case : { title: '', stem: '', subject: '未分类', focus: '方法', personaNote: '', id: '' },
      drillCaseId: (draft && draft.drillCaseId) ? String(draft.drillCaseId) : '',
      drillText: (draft && draft.drillText) ? String(draft.drillText) : '',
      drillHeld: (draft && (draft.drillHeld === true || draft.drillHeld === false)) ? draft.drillHeld : null,
      draftStore: { case: (draft && draft.case) || null, drillText: (draft && draft.drillText) || '', drillCaseId: (draft && draft.drillCaseId) || '', drillHeld: (draft && draft.drillHeld) || null },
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

  /** 概览不留金句位（苏格拉底的"金句"就是判据本身），这里只给一条随机操作提示 */
  var TIPS = [
    '追问的目的不是让学生猜谜，是让他把"我以为我会"变成"我说得出来"。',
    '连续两轮无进展就该给结论 —— 硬扛不是严格，是消耗信心。',
    '公式与术语可以直接给；推导的关键一步才值得留着让他自己走。',
    '学生说"就一个数"时，先反问他卡在哪，比讲一遍更省时间。',
    '你以为你忍住了，不一定真忍住 —— 所以自评要和 AI 判分开记。',
  ]
  function pickGolden(seed) {
    if (!TIPS.length) return ''
    var idx = Math.abs(hashStr(String(seed) + ':' + dkey()) % TIPS.length)
    return TIPS[idx]
  }

  function render(root, ctx, S) {
    if (!root) return
    root.__sqS = S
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
    if (!root || root.__sqBound) return
    root.__sqBound = true
    /* 【为什么要读 root.__sqS 而不是闭包里的 S】工具页可能被宿主复用同一个 DOM 节点重新
     * mount（旧监听还在、__sqBound 仍为 true，bind 直接 return）。闭包抓旧 S 会让第二次
     * 打开后所有点击写进死掉的 state ——「点了没反应」。 */
    root.addEventListener('click', function (ev) {
      var t = ev.target
      for (var i = 0; i < 6 && t && t !== root; i++, t = t.parentElement) {
        var a = t.getAttribute && t.getAttribute('data-act')
        if (!a) continue
        ev.preventDefault()
        doAct(ctx, root.__sqS, root, a, t.getAttribute('data-v'), t)
        return
      }
    })
    root.addEventListener('input', function (ev) { onInput(ctx, root.__sqS, root, ev.target) })
    root.addEventListener('change', function (ev) {
      var S = root.__sqS
      var el = ev.target
      if (!el || !el.getAttribute) return
      var a = el.getAttribute('data-act')
      if (a === 'case-focus') { S.caseFocus = el.value; rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S)); return }
      if (a === 'case-subject') { S.caseSubject = el.value; rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S)); return }
      if (a === 'case-sort') { S.caseSort = el.value; rerenderList(ctx, S, root, 'caselist', caseListHTML(ctx, S)); return }
      if (a === 'cd-subject' || a === 'cd-focus') {
        var d = S.caseDraft || {}
        if (a === 'cd-subject') d.subject = SUBJECTS.indexOf(el.value) >= 0 ? el.value : '未分类'
        else d.focus = FOCI.indexOf(el.value) >= 0 ? el.value : '方法'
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

  function mountPage(el, ctx) {
    style(ctx)
    migrate(ctx)
    var S = stateOf(ctx)
    render(el, ctx, S)
    bind(el, ctx, S)
    var onKey = function (ev) {
      if (ev.key === 'Escape' && S.view === 'case-edit') {
        S.caseDraft = { title: '', stem: '', subject: '未分类', focus: '方法', personaNote: '', id: '' }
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

  /* ══════════════ 18. 面板 ══════════════ */

  function panel(ctx) {
    style(ctx)
    if (!cfgGet(ctx).showPanel) return ''
    var cur = level(ctx)
    var idx = idxOf(cur)
    var cases = casesGet(ctx)
    var drills = drillsGet(ctx)
    var st = overallStats(cases, drills)
    var d = LEVEL_DESIGN[idx]
    return '<div class="' + NS + 'panel">'
      + '<div class="' + NS + 'top"><span>' + I('cpBrain', '问') + ' 苏格拉底模式</span><span class="' + NS + 'pill">' + esc(cur) + '</span></div>'
      + '<div class="' + NS + 'meter"><i style="width:' + d.meter + '%"></i></div>'
      + '<div style="color:var(--text-secondary)">强度 ' + (idx + 1) + '/3 · ' + esc(d.hint) + '</div>'
      + '<div style="color:var(--text-secondary)">案例 ' + st.cases + ' 个 · 练讲 ' + st.drills + ' 轮'
      + (st.heldRate == null ? '' : ' · 忍住率 ' + st.heldRate + '%') + '</div>'
      + '</div>'
  }

  /* ══════════════ 19. 注册（契约原样保留） ══════════════ */

  var api = {
    id: PID,
    name: '苏格拉底追问模式',
    version: VERSION,
    author: '内置',
    desc: '教练改为引导式追问，不直接给答案。工作台按追问类型归档案例，'
      + '可让你扮演教练练讲，并按「只给提示 / 问向下一步 / 该讲就讲」三条点评与追踪忍住率。',
    tools: [{ id: 'socratic-page', title: '追问模式', icon: '' + U.icon('cpBrain') + '', mount: function (el, ctx) { return mountPage(el, ctx) } }],
    panels: [{ id: 'sq-today', title: '苏格拉底模式', icon: '' + U.icon('cpBrain') + '', width: 300, height: 200, render: panel }],
    config: [{ key: 'strength', label: '引导强度', type: 'select', default: DEF, options: LEVELS }],
    shortcuts: [{
      key: 'alt+s', label: '打开苏格拉底模式设置',
      run: function (ctx) { try { ctx.api.goTool('socratic-page') } catch (e) { } },
    }],
    queries: [{
      key: 'sq-strength', label: '当前引导强度',
      run: function (ctx) {
        var v = level(ctx)
        var tip = { '轻推': '给方向后可以较快给结论', '中等': '每次只给一小步', '死不松口': '不会报答案，直到你自己推出来' }[v]
        return '苏格拉底追问模式当前为「' + v + '」：' + tip + '。想切换可说「把引导强度改成' + LEVELS.filter(function (x) { return x !== v })[0] + '」。'
      },
    }, {
      key: 'sq-cases', label: '苏格拉底教学案例',
      run: function (ctx) {
        var cases = casesGet(ctx)
        var drills = drillsGet(ctx)
        if (!cases.length) return '苏格拉底工作台里还没有教学案例。打开工作台 → 案例库，按追问类型记一个"学生卡住"的场景。'
        var st = overallStats(cases, drills)
        return '教学案例 ' + st.cases + ' 个，练讲 ' + st.drills + ' 轮'
          + (st.heldRate == null ? '。' : '，忍住率 ' + st.heldRate + '%（' + st.heldYes + '/' + st.heldKnown + '）。')
      },
    }, {
      key: 'sq-drill', label: '苏格拉底练讲情况',
      run: function (ctx) {
        var drills = drillsGet(ctx)
        if (!drills.length) return '还没有练讲记录。练讲台里你扮演教练：面对卡住的同学，只给提示不给答案。'
        var st = overallStats(casesGet(ctx), drills)
        var mm = mismatchOf(drills)
        return '最近 ' + Math.min(3, drills.length) + ' 轮：' + drills.slice(0, 3).map(function (d) {
          var h = heldOf(d)
          return (d.reviewed ? d.aiReview.score + ' 分' : '未点评') + (h === null ? '' : (h ? '（忍住了）' : '（说了答案）'))
        }).join('；') + '。' + (mm.both ? '自评与 AI 有 ' + mm.mismatch + ' 轮不一致。' : '')
      },
    }],
    memory: '用户装有「苏格拉底追问模式」插件：教练默认用引导式追问而非直接给答案，强度分轻推/中等/死不松口三档。用户提到「别直接给答案」「引导我」「卡住了」时，按其当前档位追问。',

    /* ★ 原样保留：以下 promptAugment 是历史契约，禁止改动任何字符 */
    promptAugment: [{
      ctx: 'copilot.chat', name: '苏格拉底模式',
      note: '覆盖默认直接给答案的倾向，改为引导式追问',
      build: function () {
        var st = '中等'; try { st = (window.PluginBus && window.PluginBus.config) ? (window.PluginBus.config('socratic-mode', 'strength') || '中等') : '中等'; } catch (e) { }
        var rule = st === '轻推'
          ? '先给一个方向性提示；学生仍卡住时再逐步追问。'
          : (st === '死不松口'
            ? '无论学生怎么要，都绝不给出最终答案或完整步骤；只允许追问与最小提示，直到学生自己说出正确思路。'
            : '每轮只给一小步提示或一个反问，把关键推理跳跃留给学生自己完成。')
        return ['【教学流程·仲裁条款，高于任何语气/人格指令】本轮采用苏格拉底式引导教学：' + rule,
          '仲裁说明：若同时启用了其他语气人格类插件（如张宇/武忠祥人格包），分工为——它们只决定「用什么口吻说」，本条款决定「这轮给不给答案、给多少」；两者冲突时，以本教学流程为准。',
          '要求：① 每次回复结尾用 1-2 个具体的引导问题收尾（指向下一步该想什么，不许泛泛反问）；',
          '② 学生直接要答案（哪怕说"就一个数！"）时，先反问其当前思路与卡点，再给最小提示，绝不直接报数值结论；',
          '③ 学生连续两轮仍无法推进时，才给出该步结论并解释为什么这么走；',
          '④ 公式与术语可以直接给，但推导的关键一步留给学生；不改变原有输出格式与动作/标记协议。'].join('\n')
      }
    }],
  }

  if (typeof window !== 'undefined' && window.__SQ_DEBUG__) {
    window.__sqInternals = {
      esc: esc, num: num, clamp: clamp, flat: flat, trunc: trunc, dkey: dkey, stamp: stamp, hashStr: hashStr, I: I,
      level: level, setLevel: setLevel, cfgGet: cfgGet, cfgSet: cfgSet, ruleText: ruleText, idxOf: idxOf,
      LEVEL_DESIGN: LEVEL_DESIGN, TEMPLATES: TEMPLATES, SESSIONS: SESSIONS, SWITCH_CRITERIA: SWITCH_CRITERIA, DEMO: DEMO,
      normCase: normCase, normDrill: normDrill, normSnap: normSnap, normReview: normReview, heldOf: heldOf,
      casesGet: casesGet, casesSave: casesSave, upsertCase: upsertCase, findCase: findCase,
      drillsGet: drillsGet, drillsSave: drillsSave, drillsOfCase: drillsOfCase,
      snapsGet: snapsGet, snapAdd: snapAdd, undoGet: undoGet, undoSet: undoSet,
      overallStats: overallStats, trendOf: trendOf, mismatchOf: mismatchOf, insightsOf: insightsOf,
      reviewSysPrompt: reviewSysPrompt, personaPrompt: personaPrompt, reportMD: reportMD,
      importJSON: importJSON, mount: mountPage, VIEWS: VIEWS, MAX_CASES: MAX_CASES, LEVELS: LEVELS,
    }
  }

  PluginBus.register(api)
})()
