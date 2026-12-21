/* error-pathology.plugin.js — 错因病理舱 v1.0.0
 *
 * 不是第三份错题本：Store.mistakes 永远是题目事实源；本插件只保存诊断、干预和复测。
 * 闭环：取样 → 证据化诊断 → 开一项可证伪干预 → 到期盲测 → 比较前后表现 → 归档。
 * 离线规则只给“假设”，绝不把关键词命中伪装成 AI 确诊；AI 失败不影响任何主流程。
 */
;(function () {
  'use strict'

  let VERSION = '1.0.0'
  let PID = 'error-pathology'
  let NS = 'ep-'
  let DB_KEY = 'epDatabase'
  let UNDO_KEY = 'epUndo'
  let KEEP_KEY = 'epWorkspace'
  let AI_CTX = 'plugin.error-pathology.diagnosis'
  let MAX_CASES = 500
  let MAX_TRIALS = 300
  let MAX_EVENTS = 800
  let DAY = 86400000

  let VIEWS = [
    ['ward', '病理总览'],
    ['cases', '病例档案'],
    ['lab', '诊断台'],
    ['trials', '干预实验'],
    ['archive', '复盘与备份']
  ]

  /* 病理 taxonomy 的每条处方必须能被后续复测证伪，而不是“下次认真”。 */
  let TAXONOMY = [
    {
      id: 'concept-gap', name: '概念缺口', short: '概念',
      color: '#7c6cf2', weight: 1.0,
      definition: '不知道定义、定理或适用条件，无法稳定复述最基本的事实。',
      signals: ['不会', '没学过', '忘记定义', '概念不清', '公式没记住', '不知道定理', '没背'],
      evidence: ['能否不看资料说出定义与条件', '换一个表述还能否识别同一概念'],
      prescription: '合上答案，用 90 秒写出定义、两个适用条件和一个反例；随后做一道只换表述的识别题。',
      verification: '隔 24 小时盲写定义与条件，再完成一道非同题识别题。',
      anti: '只把解析抄一遍，或重新看一遍视频就算掌握。'
    },
    {
      id: 'condition-blind', name: '条件盲区', short: '条件',
      color: '#9a6cf2', weight: 1.15,
      definition: '知道结论，却忽略定义域、范围、顺序、正负、充分必要等前提。',
      signals: ['定义域', '条件', '范围', '忽略', '前提', '正负', '充分必要', '等于零'],
      evidence: ['答案中哪一步第一次使用了被忽略的条件', '删掉该条件后能否构造反例'],
      prescription: '把题目条件逐条编号，每写一步标注所用条件编号；最后为一个条件构造删除后的反例。',
      verification: '完成一道形似但条件有微变的题，并主动指出变化导致结论何处不同。',
      anti: '只在题干上画几个圈，却不解释条件在哪一步生效。'
    },
    {
      id: 'model-misread', name: '模型误判', short: '建模',
      color: '#527de8', weight: 1.1,
      definition: '把问题归入了错误的结构或题型，后续计算再精确也沿着错路走。',
      signals: ['题型', '没看出', '模型', '思路不对', '方法用错', '套错', '建错'],
      evidence: ['最初识别出的题型是什么', '哪个结构特征否定了原来的模型'],
      prescription: '只做题型识别不做计算：比较三道同壳不同构题，写出选择模型的两个判别特征。',
      verification: '打乱三道题的包装后重新分类，并说明排除其他模型的理由。',
      anti: '背下这道题的完整套路，下一步继续刷同模板题。'
    },
    {
      id: 'algebra-slip', name: '运算滑落', short: '运算',
      color: '#3287c9', weight: 0.8,
      definition: '路线正确，但符号、移项、展开、约分或基本算术出现局部失误。',
      signals: ['算错', '符号', '抄错', '计算', '展开', '约分', '移项', '粗心'],
      evidence: ['最早出错的具体等式是哪一行', '错误是否会在相邻步骤被量纲或估算发现'],
      prescription: '重算时只保留关键等式，每两步做一次符号、量纲或数量级检查；不追求满页竖式。',
      verification: '限时完成两道同运算负荷题，要求写出一次独立验算而非重复原过程。',
      anti: '把错误统称粗心，然后从头把同样过程再抄一遍。'
    },
    {
      id: 'logic-leap', name: '逻辑跳步', short: '逻辑',
      color: '#3978a8', weight: 1.05,
      definition: '结论可能对，但从上一句到下一句缺少可接受的推理桥梁。',
      signals: ['跳步', '逻辑', '推不出', '理由不足', '循环论证', '显然', '证明不严'],
      evidence: ['哪一句话需要额外前提才能成立', '能否找到满足前文却不满足后文的例子'],
      prescription: '把答案改成“因为—所以—依据”三列，每个结论显式引用前句或已知条件。',
      verification: '请他人或 AI 只按写出的句子检查，不补充脑内省略的理由。',
      anti: '用“显然”“易知”掩盖自己也无法补出的那一步。'
    },
    {
      id: 'representation', name: '表征转换失败', short: '转换',
      color: '#2a9d9f', weight: 0.95,
      definition: '文字、图形、符号、表格之间没有转换成功，并非缺少知识点本身。',
      signals: ['图没画', '看不懂题', '转化', '画图', '几何关系', '表格', '文字题'],
      evidence: ['把题意换一种表示后是否立刻会做', '原表示中漏掉了哪个对象或关系'],
      prescription: '把题目分别翻译为图、符号和一句人话，三者在对象与关系上逐一对应。',
      verification: '给一段新材料，先独立选择最省力的表征并说明理由，再开始求解。',
      anti: '照着解析的图描一遍，没有重新经历转换。'
    },
    {
      id: 'memory-retrieval', name: '提取失败', short: '提取',
      color: '#2c9a73', weight: 0.85,
      definition: '看答案觉得熟，却没有提示时无法主动回忆，本质是再认被误当回忆。',
      signals: ['看答案会', '想不起来', '没回忆起', '熟悉', '一见就懂', '背诵', '提取'],
      evidence: ['遮住答案后能否独立写出关键第一步', '熟悉感是否出现在看到解析之后'],
      prescription: '停止重读，做三次“空白纸提取”：立即、十分钟后、次日；每次先写再对照补漏。',
      verification: '次日无任何提示写出核心链条，按实际提取完整度而非流畅感评分。',
      anti: '用“我看得懂”代替“我能独立提取”。'
    },
    {
      id: 'strategy-choice', name: '策略选择低效', short: '策略',
      color: '#7b9c45', weight: 0.75,
      definition: '最终能做对，但路线过长、计算量失控，考场机会成本明显过高。',
      signals: ['方法太麻烦', '算很久', '简便方法', '绕路', '技巧', '计算量大', '慢'],
      evidence: ['冗长路线从哪个决策点开始', '更短路线的触发信号是什么'],
      prescription: '先比较两条路线的第一步与估算成本，再完整算短路线；记录可复用的路线选择信号。',
      verification: '三道同构题只做路线选择与时间预估，再完成其中最易选错的一道。',
      anti: '只背捷径结论，不知道它为什么比原路线短。'
    },
    {
      id: 'time-panic', name: '压力下失稳', short: '失稳',
      color: '#bf9138', weight: 0.9,
      definition: '平时能做而在限时、连续失败或临近结束时出现注意狭窄与决策变形。',
      signals: ['紧张', '慌', '时间不够', '考试不会', '心态', '着急', '来不及'],
      evidence: ['非限时重做是否稳定恢复', '最先改变的是阅读、计算还是检查策略'],
      prescription: '做一次短时限分段演练：到点先标记可读条件与可得分步骤，再决定是否止损。',
      verification: '在相同时间预算下完成同难度新题，记录停顿点和是否执行预设止损。',
      anti: '只写“调整心态”，或无限延长限时让问题消失。'
    },
    {
      id: 'question-misread', name: '设问偏移', short: '审题',
      color: '#d37938', weight: 0.9,
      definition: '求的是 A，却回答了 B；否定、比较对象、单位或问题边界被读丢。',
      signals: ['审错题', '看错题', '问的是', '没注意不', '单位', '选错', '答非所问'],
      evidence: ['最终答案对应的是哪一个设问', '否定词、比较级或单位在哪里改变答案'],
      prescription: '作答前用一句话复述“求什么、限制什么、以什么单位回答”，末尾再逐项对照。',
      verification: '做两道只改设问方向的题，写出两题答案为何不能直接互用。',
      anti: '泛泛提醒自己细心，却不设置输出前后的核对点。'
    },
    {
      id: 'option-trap', name: '选项诱饵识别失败', short: '诱饵',
      color: '#d45f58', weight: 0.85,
      definition: '被偷换概念、以偏概全、绝对化或部分正确的选项带走。',
      signals: ['选项', '排除', '偷换', '绝对化', '以偏概全', '张冠李戴', '干扰项'],
      evidence: ['错误选项哪半句是真的、哪一处偷换', '原文或条件能否逐字支持它'],
      prescription: '对四个选项分别写“证据位置＋判定”，错误选项只标发生质变的最小片段。',
      verification: '重做一组新选项，先排除后选答案，并解释最强干扰项为何不成立。',
      anti: '只记正确选项字母，不分析当时为什么觉得错项也对。'
    },
    {
      id: 'calibration', name: '置信度失准', short: '校准',
      color: '#c34f7d', weight: 1.0,
      definition: '自信程度与真实正确率脱节，导致该检查的没检查、不该恋战的反复纠缠。',
      signals: ['以为对', '很有把握', '不确定', '蒙对', '感觉会', '自信', '没想到会错'],
      evidence: ['作答时的把握档位是多少', '同把握档位历史正确率是否显著偏离'],
      prescription: '每次提交前记录 50%、70%、90% 把握；复盘只比较同档预测与结果，不用结果倒推当时。',
      verification: '积累至少十次带预测的新作答，观察高档错误率与低档蒙对率是否收敛。',
      anti: '用一次蒙对证明实力，或用一次失误否定全部能力。'
    }
  ]

  let INTERVENTION_LIBRARY = {
    'concept-gap': ['空白纸复述', '定义条件卡', '正例反例对照'],
    'condition-blind': ['条件编号法', '删条件反例', '微变条件对照'],
    'model-misread': ['只识别不求解', '同壳异构比较', '模型排除清单'],
    'algebra-slip': ['关键行重算', '量纲与估算', '独立逆运算'],
    'logic-leap': ['因为所以依据', '前提引用审计', '反例压力测试'],
    'representation': ['图文互译', '符号对象对齐', '双表征求解'],
    'memory-retrieval': ['三次空白提取', '提示递减', '延迟复述'],
    'strategy-choice': ['双路线估价', '首步决策训练', '成本预算'],
    'time-panic': ['短时限分段', '止损演练', '呼吸与重启脚本'],
    'question-misread': ['设问复述', '输出单位核对', '否定词对照'],
    'option-trap': ['逐项证据定位', '最小偷换片段', '最强干扰项复盘'],
    'calibration': ['作答前预测', '分档命中率', '结果盲复盘']
  }

  let STATUS = {
    active: '待干预',
    running: '干预中',
    verify: '待复测',
    passed: '已控制',
    recurrent: '仍复发',
    archived: '已归档'
  }

  let EVENT_LABEL = {
    import: '导入病例', diagnose: '更新诊断', prescribe: '开立干预',
    checkin: '干预打卡', verify: '记录复测', relapse: '记录复发',
    archive: '归档', edit: '编辑', restore: '恢复备份'
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function clip(s, n) { s = flat(s); return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s }
  function num(v, d) { let n = Number(v); return isFinite(n) ? n : (d == null ? 0 : d) }
  function clamp(v, lo, hi, d) { return Math.max(lo, Math.min(hi, num(v, d == null ? lo : d))) }
  function int(v, lo, hi, d) { return Math.round(clamp(v, lo, hi, d)) }
  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }
  function clone(v) { try { return JSON.parse(JSON.stringify(v)) } catch (e) { return null } }
  function pad(n) { return n < 10 ? '0' + n : String(n) }
  function dayKey(t) {
    let d = t == null ? new Date() : new Date(t)
    if (isNaN(d.getTime())) d = new Date()
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  }
  function parseDay(k) {
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(k || ''))
    if (!m) return new Date(NaN)
    return new Date(num(m[1]), num(m[2]) - 1, num(m[3]))
  }
  function addDays(k, n) { let d = parseDay(k); d.setDate(d.getDate() + n); return dayKey(d) }
  function diffDays(a, b) {
    let aa = Date.UTC(parseDay(a).getFullYear(), parseDay(a).getMonth(), parseDay(a).getDate())
    let bb = Date.UTC(parseDay(b).getFullYear(), parseDay(b).getMonth(), parseDay(b).getDate())
    return Math.round((bb - aa) / DAY)
  }
  function fmtDate(t) {
    if (!t) return '—'
    let d = new Date(t)
    if (isNaN(d.getTime())) return String(t)
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  }
  function hash(s) {
    let h = 2166136261
    s = String(s || '')
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
    return (h >>> 0).toString(36)
  }
  function uniq(a) {
    let seen = {}, out = []
    ;(a || []).forEach(function (x) {
      let k = String(x || '')
      if (k && !seen[k]) { seen[k] = true; out.push(k) }
    })
    return out
  }
  function sum(a, fn) { return (a || []).reduce(function (s, x, i) { return s + num(fn ? fn(x, i) : x, 0) }, 0) }
  function average(a) { return a && a.length ? sum(a) / a.length : 0 }
  function percent(a, b) { return b ? Math.round(a * 1000 / b) / 10 : 0 }
  function sortBy(a, fn, desc) {
    return (a || []).slice().sort(function (x, y) {
      let xx = fn(x), yy = fn(y)
      return (xx < yy ? -1 : xx > yy ? 1 : 0) * (desc ? -1 : 1)
    })
  }
  function tax(id) { return TAXONOMY.find(function (x) { return x.id === id }) || TAXONOMY[0] }
  function safeArray(v) { return Array.isArray(v) ? v : [] }
  function toast(ctx, text, level) {
    try { ctx.Toast.show(String(text), level || 'info', 3200) } catch (e) { }
  }
  function download(ctx, name, text, type) {
    ctx.api.download(name, text, type || 'application/json;charset=utf-8')
  }
  function confirm(ctx, title, html, fn) {
    let fired = false
    function once() { if (!fired) { fired = true; fn() } }
    try {
      if (ctx.api && typeof ctx.api.confirm === 'function') {
        let r = ctx.api.confirm(title, html, once)
        if (r === true) once()
        return
      }
    } catch (e) { }
    if (typeof window !== 'undefined' && window.confirm && window.confirm(title)) once()
  }

  function blankDb() {
    return { schema: 1, cases: [], trials: [], events: [], updatedAt: Date.now() }
  }

  function normalizeEvidence(v) {
    return safeArray(v).slice(0, 8).map(function (x) {
      if (typeof x === 'string') return { text: clip(x, 260), source: 'manual', at: Date.now() }
      if (!x || typeof x !== 'object') return null
      return {
        text: clip(x.text || x.quote || x.evidence, 260),
        source: ['manual', 'rule', 'ai', 'import'].indexOf(x.source) >= 0 ? x.source : 'manual',
        at: num(x.at, Date.now())
      }
    }).filter(function (x) { return x && x.text })
  }

  function normalizeCase(c) {
    if (!c || typeof c !== 'object') return null
    let stem = String(c.stem || c.question || c.desc || '').slice(0, 12000)
    if (!flat(stem)) return null
    let cause = TAXONOMY.some(function (x) { return x.id === c.cause }) ? c.cause : ''
    let status = Object.keys(STATUS).indexOf(c.status) >= 0 ? c.status : 'active'
    let created = num(c.createdAt, Date.now())
    return {
      id: String(c.id || uid('case')).slice(0, 80),
      sourceId: String(c.sourceId || '').slice(0, 100),
      dedup: String(c.dedup || hash(stem + '|' + (c.subject || ''))).slice(0, 100),
      subject: clip(c.subject || '未分科', 40),
      topic: clip(c.topic || c.topicName || '未标考点', 100),
      stem: stem,
      answer: String(c.answer || '').slice(0, 6000),
      solution: String(c.solution || '').slice(0, 10000),
      source: clip(c.source || '手动建档', 160),
      starred: !!c.starred,
      cause: cause,
      confidence: int(c.confidence, 0, 100, 50),
      predicted: int(c.predicted, 0, 100, 50),
      evidence: normalizeEvidence(c.evidence),
      note: String(c.note || '').slice(0, 2000),
      status: status,
      createdAt: created,
      updatedAt: num(c.updatedAt, created),
      diagnosisAt: num(c.diagnosisAt, 0),
      baselineScore: int(c.baselineScore, 0, 100, 0),
      recurrence: int(c.recurrence, 0, 999, 0),
      tags: uniq(safeArray(c.tags).map(function (x) { return clip(x, 24) })).slice(0, 12),
      imported: !!c.imported
    }
  }

  function normalizeTrial(t) {
    if (!t || typeof t !== 'object') return null
    let status = ['planned', 'running', 'due', 'passed', 'failed', 'cancelled'].indexOf(t.status) >= 0 ? t.status : 'planned'
    let checkins = safeArray(t.checkins).slice(0, 30).map(function (x) {
      return { day: dayKey(x && x.day), done: !!(x && x.done), note: clip(x && x.note, 300), at: num(x && x.at, Date.now()) }
    })
    return {
      id: String(t.id || uid('trial')).slice(0, 80),
      caseId: String(t.caseId || '').slice(0, 80),
      cause: TAXONOMY.some(function (x) { return x.id === t.cause }) ? t.cause : 'concept-gap',
      method: clip(t.method, 100),
      hypothesis: String(t.hypothesis || '').slice(0, 1200),
      plan: String(t.plan || '').slice(0, 3000),
      metric: clip(t.metric || '同构新题独立作答', 160),
      baseline: int(t.baseline, 0, 100, 0),
      target: int(t.target, 1, 100, 80),
      start: dayKey(t.start),
      due: dayKey(t.due || addDays(dayKey(), 3)),
      status: status,
      checkins: checkins,
      createdAt: num(t.createdAt, Date.now()),
      result: t.result && typeof t.result === 'object' ? {
        score: int(t.result.score, 0, 100, 0),
        independent: t.result.independent !== false,
        newQuestion: t.result.newQuestion !== false,
        predicted: int(t.result.predicted, 0, 100, 50),
        note: String(t.result.note || '').slice(0, 1200),
        at: num(t.result.at, Date.now())
      } : null
    }
  }

  function dbGet(ctx) {
    let raw = null
    try { raw = ctx.data(DB_KEY) } catch (e) { }
    if (!raw || typeof raw !== 'object') return blankDb()
    let db = {
      schema: 1,
      cases: safeArray(raw.cases).map(normalizeCase).filter(Boolean).slice(0, MAX_CASES),
      trials: safeArray(raw.trials).map(normalizeTrial).filter(Boolean).slice(0, MAX_TRIALS),
      events: safeArray(raw.events).slice(0, MAX_EVENTS).map(function (e) {
        return {
          id: String(e.id || uid('event')).slice(0, 80),
          type: String(e.type || 'edit').slice(0, 30),
          caseId: String(e.caseId || '').slice(0, 80),
          text: clip(e.text, 240),
          at: num(e.at, Date.now()),
          data: e.data && typeof e.data === 'object' ? e.data : null
        }
      }),
      updatedAt: num(raw.updatedAt, Date.now())
    }
    db.trials.forEach(function (t) {
      if ((t.status === 'running' || t.status === 'planned') && diffDays(dayKey(), t.due) <= 0) t.status = 'due'
    })
    return db
  }

  /* 宿主 keep 是 {get,set}；函数形态仅用于旧快照与测试适配，不改写宿主 ctx。 */
  function keep(ctx, key, value) {
    let slot = ctx.keep, write = arguments.length >= 3
    if (slot && typeof slot.get === 'function') return write ? slot.set(key, value) : slot.get(key)
    if (typeof slot === 'function') return write ? slot(key, value) : slot(key)
    return null
  }

  function dbSave(ctx, db) {
    db.updatedAt = Date.now()
    db.cases = db.cases.slice(0, MAX_CASES)
    db.trials = db.trials.slice(0, MAX_TRIALS)
    db.events = db.events.slice(0, MAX_EVENTS)
    ctx.data(DB_KEY, db)
    return db
  }

  function logEvent(db, type, caseId, text, data) {
    db.events.unshift({ id: uid('event'), type: type, caseId: caseId || '', text: clip(text, 240), at: Date.now(), data: data || null })
    db.events = db.events.slice(0, MAX_EVENTS)
  }

  function caseOf(db, id) { return db.cases.find(function (c) { return c.id === id }) }
  function trialOf(db, id) { return db.trials.find(function (t) { return t.id === id }) }
  function trialsFor(db, caseId) { return db.trials.filter(function (t) { return t.caseId === caseId }) }

  function sourceMistakes(ctx) {
    try {
      let st = ctx.Store.get() || {}
      return safeArray(st.mistakes).filter(function (m) { return m && flat(m.stem || m.desc) })
    } catch (e) { return [] }
  }

  function fromMistake(m) {
    let stem = String(m.stem || m.desc || '')
    return normalizeCase({
      id: uid('case'), sourceId: String(m.id || ''),
      dedup: hash(stem + '|' + (m.subject || '')),
      subject: m.subject || '未分科', topic: m.topicName || m.refId || '未标考点',
      stem: stem, answer: m.answer || '', solution: m.solution || (m.aiAnalysis && m.aiAnalysis.solution) || '',
      source: m.examTitle || m.sourceLabel || m.source || '站内错题本',
      note: m.note || m.trap || '', starred: !!m.starred, imported: true,
      evidence: [{ text: m.note || m.trap || '由站内错题本导入，等待补充作答证据。', source: 'import' }]
    })
  }

  function importMistakes(ctx, ids) {
    let db = dbGet(ctx), existing = {}
    db.cases.forEach(function (c) { existing[c.dedup] = true; if (c.sourceId) existing['id:' + c.sourceId] = true })
    let wanted = ids && ids.length ? ids.map(String) : null
    let added = 0, skipped = 0
    sourceMistakes(ctx).forEach(function (m) {
      let sourceKey = String(m.id || hash(String(m.stem || m.desc || '') + '|' + (m.subject || '')))
      if (wanted && wanted.indexOf(sourceKey) < 0) return
      let c = fromMistake(m)
      if (existing[c.dedup] || (c.sourceId && existing['id:' + c.sourceId])) { skipped++; return }
      existing[c.dedup] = true
      if (c.sourceId) existing['id:' + c.sourceId] = true
      db.cases.unshift(c)
      logEvent(db, 'import', c.id, '从错题本导入：' + clip(c.stem, 60))
      added++
    })
    dbSave(ctx, db)
    return { added: added, skipped: skipped, db: db }
  }

  /* 规则诊断输出可解释的“假设排序”。证据不足时显式返回低置信度。 */
  function diagnoseLocal(input) {
    let text = flat([input.stem, input.note, input.solution, safeArray(input.evidence).map(function (e) { return e.text || e }).join(' ')].join(' ')).toLowerCase()
    let ranked = TAXONOMY.map(function (t) {
      let hits = t.signals.filter(function (s) { return text.indexOf(s.toLowerCase()) >= 0 })
      let score = hits.length * 28
      if (input.predicted >= 80 && /错|不会|失败|失分/.test(text) && t.id === 'calibration') score += 26
      if (input.predicted <= 55 && /对|蒙对|正确/.test(text) && t.id === 'calibration') score += 18
      if (t.id === 'concept-gap' && !hits.length) score = 6
      return { id: t.id, name: t.name, score: score, hits: hits, weight: t.weight }
    })
    ranked.sort(function (a, b) { return (b.score * b.weight) - (a.score * a.weight) })
    let top = ranked[0]
    let evidenceCount = normalizeEvidence(input.evidence).length
    let confidence = int(22 + top.score * 0.55 + evidenceCount * 6, 5, 88, 20)
    let evidence = top.hits.map(function (h) { return { text: '材料中出现信号：“' + h + '”。这只是假设线索，需用反例或复测验证。', source: 'rule', at: Date.now() } })
    if (!evidence.length) evidence.push({ text: '没有足够错因关键词；先补“当时第一步怎么想、在哪一步卡住”。', source: 'rule', at: Date.now() })
    return {
      cause: top.score >= 20 ? top.id : '',
      ranked: ranked.slice(0, 3),
      confidence: top.score >= 20 ? confidence : Math.min(confidence, 25),
      evidence: evidence,
      question: top.score >= 20 ? tax(top.id).evidence[0] : '你当时第一步怎么判断？最早从哪里开始与正确路线分开？',
      deterministic: true
    }
  }

  function recurrenceRisk(c, db) {
    let ts = trialsFor(db, c.id)
    let failed = ts.filter(function (t) { return t.status === 'failed' }).length
    let passed = ts.filter(function (t) { return t.status === 'passed' }).length
    let days = Math.max(0, diffDays(c.updatedAt ? dayKey(c.updatedAt) : dayKey(), dayKey()))
    let score = 20 + c.recurrence * 16 + failed * 22 - passed * 12 + Math.min(20, days * 2)
    if (c.status === 'recurrent') score += 28
    if (c.status === 'archived') score -= 35
    return int(score, 0, 100, 0)
  }

  function priority(c, db) {
    let risk = recurrenceRisk(c, db)
    let star = c.starred ? 12 : 0
    let diagnosed = c.cause ? 0 : 15
    let archived = c.status === 'archived' ? -100 : 0
    return risk + star + diagnosed + archived
  }

  function caseSimilarity(a, b) {
    let score = 0
    if (a.cause && a.cause === b.cause) score += 38
    if (a.subject === b.subject) score += 14
    if (a.topic === b.topic) score += 28
    let at = tokenSet(a.stem), bt = tokenSet(b.stem)
    let common = at.filter(function (x) { return bt.indexOf(x) >= 0 })
    score += Math.min(20, common.length * 2)
    return int(score, 0, 100, 0)
  }

  function tokenSet(text) {
    let s = String(text || '').toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, ' ')
    let ascii = s.match(/[a-z0-9_]{2,}/g) || []
    let zh = s.replace(/[a-z0-9_\s]+/g, '')
    let grams = []
    for (let i = 0; i < zh.length - 1; i++) grams.push(zh.slice(i, i + 2))
    return uniq(ascii.concat(grams)).slice(0, 240)
  }

  function buildPlan(c, method, baseline, target, start, due) {
    let t = tax(c.cause || 'concept-gap')
    let m = method || INTERVENTION_LIBRARY[t.id][0]
    let days = Math.max(1, diffDays(start, due))
    return {
      caseId: c.id, cause: t.id, method: m,
      hypothesis: '如果「' + m + '」针对的是' + t.name + '，那么在无提示同构新题上，得分应从 ' + baseline + ' 提升到至少 ' + target + '。',
      plan: [
        '第 1 天｜基线：遮住解析，记录第一步、最早卡点和把握度；基线分 ' + baseline + '。',
        '干预期｜执行：' + t.prescription,
        '干预期｜反证：' + t.evidence[1] + '。若不能完成，降低诊断置信度，不加码同类练习。',
        '复测日｜盲测：' + t.verification,
        '复测后｜判定：目标 ' + target + ' 分；必须独立且是新题，否则只记练习，不宣告控制。'
      ].join('\n'),
      metric: t.verification,
      baseline: baseline, target: target, start: start, due: due,
      days: days
    }
  }

  function createTrial(db, input) {
    let c = caseOf(db, input.caseId)
    if (!c) throw new Error('病例不存在')
    if (!c.cause) throw new Error('先完成诊断，再开干预')
    let active = db.trials.find(function (t) { return t.caseId === c.id && ['planned', 'running', 'due'].indexOf(t.status) >= 0 })
    if (active) throw new Error('这个病例已有进行中的实验，请先复测或取消')
    let start = dayKey(input.start || dayKey())
    let due = dayKey(input.due || addDays(start, 3))
    if (diffDays(start, due) < 1) throw new Error('复测至少间隔 1 天，避免把短时记忆当治愈')
    let plan = buildPlan(c, input.method, int(input.baseline, 0, 100, c.baselineScore), int(input.target, 1, 100, 80), start, due)
    let trial = normalizeTrial({
      id: uid('trial'), caseId: c.id, cause: c.cause, method: plan.method,
      hypothesis: plan.hypothesis, plan: plan.plan, metric: plan.metric,
      baseline: plan.baseline, target: plan.target, start: start, due: due,
      status: 'running', createdAt: Date.now(), checkins: []
    })
    db.trials.unshift(trial)
    c.status = 'running'; c.baselineScore = plan.baseline; c.updatedAt = Date.now()
    logEvent(db, 'prescribe', c.id, '开立「' + plan.method + '」，目标 ' + plan.target + ' 分')
    return trial
  }

  function verifyTrial(db, id, input) {
    let t = trialOf(db, id)
    if (!t) throw new Error('实验不存在')
    if (t.status === 'passed' || t.status === 'failed') throw new Error('这次实验已经结算')
    let c = caseOf(db, t.caseId)
    if (!c) throw new Error('关联病例不存在')
    let score = int(input.score, 0, 100, 0)
    let independent = input.independent !== false
    let newQuestion = input.newQuestion !== false
    let valid = independent && newQuestion
    let passed = valid && score >= t.target
    t.result = {
      score: score, independent: independent, newQuestion: newQuestion,
      predicted: int(input.predicted, 0, 100, 50), note: String(input.note || '').slice(0, 1200), at: Date.now()
    }
    t.status = passed ? 'passed' : 'failed'
    c.status = passed ? 'passed' : 'recurrent'
    if (!passed) c.recurrence++
    c.predicted = t.result.predicted
    c.updatedAt = Date.now()
    if (passed) {
      c.evidence.push({ text: '复测 ' + score + ' 分（目标 ' + t.target + '），独立、同构新题；干预假设得到一次支持。', source: 'manual', at: Date.now() })
    } else {
      c.evidence.push({ text: !valid ? '复测不满足独立新题条件，不能证明干预有效。' : '复测 ' + score + ' 分未达 ' + t.target + '，需要更换诊断或干预。', source: 'manual', at: Date.now() })
    }
    c.evidence = c.evidence.slice(-8)
    logEvent(db, 'verify', c.id, (passed ? '复测通过 ' : '复测未通过 ') + score + ' 分', { trialId: t.id, valid: valid, target: t.target })
    return { trial: t, case: c, passed: passed, valid: valid }
  }

  function analytics(db) {
    let active = db.cases.filter(function (c) { return c.status !== 'archived' })
    let diagnosed = active.filter(function (c) { return c.cause })
    let settled = db.trials.filter(function (t) { return t.result })
    let passed = settled.filter(function (t) { return t.status === 'passed' })
    let valid = settled.filter(function (t) { return t.result.independent && t.result.newQuestion })
    let due = db.trials.filter(function (t) { return t.status === 'due' || (t.status === 'running' && diffDays(dayKey(), t.due) <= 0) })
    let byCause = TAXONOMY.map(function (t) {
      let rows = diagnosed.filter(function (c) { return c.cause === t.id })
      let tests = settled.filter(function (x) { return x.cause === t.id && x.result.independent && x.result.newQuestion })
      return {
        id: t.id, name: t.name, color: t.color, count: rows.length,
        risk: rows.length ? Math.round(average(rows.map(function (c) { return recurrenceRisk(c, db) }))) : 0,
        passRate: tests.length ? percent(tests.filter(function (x) { return x.status === 'passed' }).length, tests.length) : null,
        recurrence: sum(rows, function (c) { return c.recurrence })
      }
    }).filter(function (x) { return x.count }).sort(function (a, b) { return b.count - a.count || b.risk - a.risk })
    let calibration = settled.filter(function (t) { return t.result.predicted != null }).map(function (t) {
      return { predicted: t.result.predicted, actual: t.result.score, gap: t.result.predicted - t.result.score }
    })
    return {
      total: db.cases.length, active: active.length, diagnosed: diagnosed.length,
      undiagnosed: active.length - diagnosed.length,
      trials: db.trials.length, running: db.trials.filter(function (t) { return t.status === 'running' }).length,
      due: due.length, passed: passed.length, settled: settled.length,
      passRate: valid.length ? percent(passed.filter(function (t) { return t.result.independent && t.result.newQuestion }).length, valid.length) : null,
      byCause: byCause,
      calibrationGap: calibration.length ? Math.round(average(calibration.map(function (x) { return x.gap }))) : null,
      highRisk: sortBy(active, function (c) { return priority(c, db) }, true).slice(0, 8),
      recent: db.events.slice(0, 12)
    }
  }

  function archiveJSON(ctx) {
    return JSON.stringify({ format: 'yali-error-pathology', schema: 1, version: VERSION, exportedAt: new Date().toISOString(), data: dbGet(ctx) }, null, 2)
  }

  function restoreJSON(ctx, text, mode) {
    let payload = JSON.parse(text)
    let raw = payload && payload.data ? payload.data : payload
    if (!raw || !Array.isArray(raw.cases) || !Array.isArray(raw.trials)) throw new Error('不是有效的错因病理舱备份')
    let incoming = {
      cases: raw.cases.map(normalizeCase).filter(Boolean),
      trials: raw.trials.map(normalizeTrial).filter(Boolean),
      events: safeArray(raw.events)
    }
    if (!incoming.cases.length && !incoming.trials.length) throw new Error('备份中没有病例或实验')
    let db = dbGet(ctx)
    if (mode === 'replace') {
      snapshotUndo(ctx, db)
      db = { schema: 1, cases: incoming.cases, trials: incoming.trials, events: incoming.events, updatedAt: Date.now() }
      logEvent(db, 'restore', '', '整档恢复：' + incoming.cases.length + ' 病例')
    } else {
      snapshotUndo(ctx, db)
      let cmap = {}, tmap = {}
      db.cases.forEach(function (c) { cmap[c.id] = true; cmap['d:' + c.dedup] = true })
      db.trials.forEach(function (t) { tmap[t.id] = true })
      incoming.cases.forEach(function (c) {
        if (cmap[c.id] || cmap['d:' + c.dedup]) return
        db.cases.push(c); cmap[c.id] = true; cmap['d:' + c.dedup] = true
      })
      incoming.trials.forEach(function (t) { if (!tmap[t.id] && caseOf(db, t.caseId)) { db.trials.push(t); tmap[t.id] = true } })
      logEvent(db, 'restore', '', '合并恢复：当前 ' + db.cases.length + ' 病例')
    }
    dbSave(ctx, db)
    return db
  }

  function snapshotUndo(ctx, db) {
    try { keep(ctx, UNDO_KEY, JSON.stringify(db)) } catch (e) { }
  }

  function undo(ctx) {
    let raw = null
    try { raw = keep(ctx, UNDO_KEY) } catch (e) { }
    if (!raw) throw new Error('没有可撤销的删除或覆盖')
    let db = JSON.parse(raw)
    ctx.data(DB_KEY, db)
    keep(ctx, UNDO_KEY, null)
    return db
  }

  function removeCase(ctx, id) {
    let db = dbGet(ctx), c = caseOf(db, id)
    if (!c) throw new Error('病例不存在')
    snapshotUndo(ctx, db)
    db.cases = db.cases.filter(function (x) { return x.id !== id })
    db.trials = db.trials.filter(function (x) { return x.caseId !== id })
    logEvent(db, 'edit', id, '删除病例及其关联实验')
    dbSave(ctx, db)
    return db
  }

  function markdownReport(db) {
    let a = analytics(db), lines = ['# 错因病理舱报告', '', '> 生成：' + new Date().toLocaleString(), '',
      '- 病例：' + a.total + '（未归档 ' + a.active + '）',
      '- 待诊断：' + a.undiagnosed,
      '- 已结算实验：' + a.settled,
      '- 有效复测通过率：' + (a.passRate == null ? '样本不足' : a.passRate + '%'), '',
      '## 病理分布', '']
    a.byCause.forEach(function (x) { lines.push('- **' + x.name + '**：' + x.count + ' 例，复发 ' + x.recurrence + ' 次，复测通过率 ' + (x.passRate == null ? '样本不足' : x.passRate + '%')) })
    lines.push('', '## 当前高优先级病例', '')
    a.highRisk.forEach(function (c) {
      lines.push('### ' + clip(c.stem, 90), '', '- 科目 / 考点：' + c.subject + ' / ' + c.topic,
        '- 假设：' + (c.cause ? tax(c.cause).name : '未诊断') + '；状态：' + STATUS[c.status],
        '- 复发：' + c.recurrence + ' 次；备注：' + (c.note || '无'), '')
    })
    lines.push('', '## 判定口径', '', '只有独立完成的同构新题且达到预设目标，才记为“已控制”；看懂解析、重做对原题不算。')
    return lines.join('\n')
  }

  function aiDiagnose(ctx, c) {
    let local = diagnoseLocal(c)
    if (!ctx.ai || !ctx.ai.has()) return Promise.resolve(local)
    let payload = {
      subject: c.subject, topic: c.topic, stem: c.stem.slice(0, 3000),
      answer: c.answer.slice(0, 1500), solution: c.solution.slice(0, 3000),
      note: c.note, evidence: c.evidence, predicted: c.predicted,
      taxonomy: TAXONOMY.map(function (t) { return { id: t.id, name: t.name, definition: t.definition } })
    }
    let sys = '你是学习科学中的错因诊断员。只能输出 JSON：{"cause":"taxonomy id或空","confidence":0-100,"evidence":["材料内的具体证据"],"alternative":"次优假设id或空","question":"一个能区分两个假设的问题"}。不要把题目难度当错因，不要编造学生过程；证据不足 cause 留空。'
    return ctx.ai.json(sys, JSON.stringify(payload), { ctx: AI_CTX }).then(function (r) {
      let cause = r && TAXONOMY.some(function (t) { return t.id === r.cause }) ? r.cause : ''
      return {
        cause: cause, confidence: int(r && r.confidence, 0, 95, local.confidence),
        evidence: normalizeEvidence(safeArray(r && r.evidence).map(function (x) { return { text: x, source: 'ai' } })),
        alternative: r && r.alternative || '', question: clip(r && r.question || local.question, 240),
        deterministic: false, local: local
      }
    }).catch(function () { return Object.assign({}, local, { aiFailed: true }) })
  }

  function css() {
    return `
.ep-root{--ep-accent:#6c63d9;--ep-soft:color-mix(in srgb,var(--ep-accent) 10%,var(--card));color:var(--text);max-width:1240px;margin:0 auto;padding:4px 0 28px}
.ep-root *{box-sizing:border-box}.ep-root button,.ep-root input,.ep-root select,.ep-root textarea{font:inherit}
.ep-shell{border:1px solid var(--line);border-radius:22px;background:var(--card);box-shadow:0 18px 50px rgba(37,42,83,.07);overflow:hidden}
.ep-hero{display:block;position:relative;padding:24px 26px 20px;background:linear-gradient(125deg,color-mix(in srgb,var(--ep-accent) 14%,var(--card)),var(--card) 60%);border-bottom:1px solid var(--line)}
.ep-hero:after{content:'';position:absolute;right:5%;top:-60px;width:210px;height:210px;border:1px solid color-mix(in srgb,var(--ep-accent) 20%,transparent);border-radius:50%;box-shadow:0 0 0 34px color-mix(in srgb,var(--ep-accent) 5%,transparent)}
.ep-eyebrow{font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--ep-accent);font-weight:800;margin-bottom:6px}
.ep-title{font-size:26px;line-height:1.2;margin:0;font-weight:850;letter-spacing:-.03em}
.ep-subtitle{margin:8px 0 0;max-width:720px;color:var(--muted);font-size:12px;line-height:1.7}
.ep-hero-actions{position:relative;z-index:1;display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}
.ep-nav{display:flex;gap:4px;overflow:auto;padding:10px 14px;border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--card) 92%,var(--bg))}
.ep-nav button{border:0;background:transparent;color:var(--muted);padding:9px 14px;border-radius:10px;white-space:nowrap;cursor:pointer;font-size:12px;font-weight:650}
.ep-nav button.on{background:var(--ep-accent);color:white;box-shadow:0 4px 14px color-mix(in srgb,var(--ep-accent) 28%,transparent)}
.ep-body{padding:20px 22px}.ep-grid{display:grid;gap:14px}.ep-grid.cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}.ep-grid.cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}.ep-grid.cols-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.ep-card{border:1px solid var(--line);border-radius:15px;background:var(--card);padding:15px;min-width:0}
.ep-card.flush{padding:0;overflow:hidden}.ep-card.soft{background:color-mix(in srgb,var(--ep-accent) 5%,var(--card))}
.ep-card-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;font-size:13px;font-weight:750}
.ep-card-title small{font-weight:500;color:var(--muted)}
.ep-stat{position:relative;overflow:hidden;min-height:110px}.ep-stat:before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--ep-accent)}
.ep-stat-value{font-size:29px;line-height:1;font-weight:850;letter-spacing:-.04em;font-variant-numeric:tabular-nums}
.ep-stat-label{margin-top:8px;color:var(--muted);font-size:11px}.ep-stat-note{margin-top:6px;font-size:10px;color:var(--muted)}
.ep-btn{border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--text);padding:7px 11px;cursor:pointer;font-size:11px;font-weight:650;transition:transform .16s,border-color .16s,background .16s}
.ep-btn:hover{border-color:var(--ep-accent);transform:translateY(-1px)}.ep-btn.primary{background:var(--ep-accent);border-color:var(--ep-accent);color:#fff}.ep-btn.danger{color:var(--danger,#c44747)}.ep-btn.small{padding:5px 8px;font-size:10px}.ep-btn:disabled{opacity:.45;cursor:not-allowed;transform:none}
.ep-input,.ep-select,.ep-textarea{width:100%;border:1px solid var(--line);border-radius:9px;background:var(--bg);color:var(--text);padding:9px 10px;outline:none;font-size:12px}
.ep-input:focus,.ep-select:focus,.ep-textarea:focus{border-color:var(--ep-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--ep-accent) 10%,transparent)}
.ep-textarea{resize:vertical;min-height:84px;line-height:1.65}.ep-field{display:grid;gap:6px;margin-bottom:11px}.ep-field label{font-size:11px;font-weight:700;color:var(--muted)}
.ep-field-hint{font-size:10px;color:var(--muted);line-height:1.5}.ep-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px}
.ep-check{display:flex;gap:8px;align-items:flex-start;font-size:11px;line-height:1.55;color:var(--muted)}.ep-check input{margin-top:3px;accent-color:var(--ep-accent)}
.ep-tag{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--line);border-radius:999px;padding:3px 7px;font-size:10px;color:var(--muted);background:var(--card)}
.ep-tag.cause{border-color:color-mix(in srgb,var(--cause) 32%,transparent);color:var(--cause);background:color-mix(in srgb,var(--cause) 8%,var(--card))}
.ep-status{font-size:10px;font-weight:700;white-space:nowrap}.ep-status:before{content:'';display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor;margin-right:5px}
.ep-case-list{display:grid;gap:9px}.ep-case{border:1px solid var(--line);border-radius:13px;padding:13px;background:var(--card);transition:border-color .15s,transform .15s;cursor:pointer}
.ep-case:hover{border-color:color-mix(in srgb,var(--ep-accent) 55%,var(--line));transform:translateY(-1px)}.ep-case.selected{border-color:var(--ep-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--ep-accent) 10%,transparent)}
.ep-case-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.ep-case-title{font-size:12px;line-height:1.65;font-weight:650;word-break:break-word}.ep-case-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:9px}
.ep-case-foot{display:flex;justify-content:space-between;gap:8px;margin-top:9px;font-size:10px;color:var(--muted)}
.ep-filter{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:13px}.ep-filter .ep-input{max-width:270px}.ep-filter .ep-select{width:auto;min-width:120px}
.ep-empty{text-align:center;padding:40px 18px;color:var(--muted);border:1px dashed var(--line);border-radius:14px;background:color-mix(in srgb,var(--bg) 65%,var(--card))}
.ep-empty-icon{width:48px;height:48px;margin:0 auto 12px;border:1px solid var(--line);border-radius:16px;display:grid;place-items:center;font-size:22px;color:var(--ep-accent);background:var(--card)}
.ep-empty b{display:block;color:var(--text);font-size:13px;margin-bottom:6px}.ep-empty p{font-size:11px;line-height:1.7;margin:0 auto 14px;max-width:420px}
.ep-risk{display:flex;align-items:center;gap:8px}.ep-risk-track{height:5px;background:var(--line);border-radius:9px;overflow:hidden;flex:1;min-width:45px}.ep-risk-fill{height:100%;border-radius:9px;background:linear-gradient(90deg,#66ad88,#d79b45,#d45f58)}
.ep-cause-row{display:grid;grid-template-columns:90px 1fr 54px;align-items:center;gap:10px;margin:11px 0;font-size:11px}.ep-bar{height:9px;border-radius:9px;background:var(--line);overflow:hidden}.ep-bar>i{display:block;height:100%;background:var(--cause);border-radius:9px;min-width:2px}
.ep-timeline{position:relative;padding-left:18px}.ep-timeline:before{content:'';position:absolute;left:4px;top:7px;bottom:7px;width:1px;background:var(--line)}
.ep-event{position:relative;padding:0 0 15px 8px;font-size:11px;line-height:1.6}.ep-event:before{content:'';position:absolute;left:-18px;top:5px;width:7px;height:7px;border-radius:50%;background:var(--ep-accent);box-shadow:0 0 0 3px var(--card)}
.ep-event time{display:block;color:var(--muted);font-size:9px;margin-top:3px}.ep-event small{display:block;color:var(--muted);margin-top:2px}
.ep-split{display:grid;grid-template-columns:minmax(280px,.9fr) minmax(350px,1.3fr);gap:16px}.ep-detail{position:sticky;top:12px;align-self:start;max-height:calc(100vh - 40px);overflow:auto}
.ep-question{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.9;max-height:250px;overflow:auto;padding:13px;border-radius:11px;background:var(--bg);border:1px solid var(--line)}
.ep-evidence{margin:9px 0;padding:10px 11px;border-left:3px solid var(--ep-accent);background:color-mix(in srgb,var(--ep-accent) 5%,var(--card));font-size:11px;line-height:1.7;border-radius:0 9px 9px 0}
.ep-evidence small{display:block;color:var(--muted);margin-top:4px}.ep-ranked{display:grid;gap:6px;margin-top:10px}.ep-ranked-row{display:flex;align-items:center;gap:8px;font-size:11px}.ep-ranked-row .ep-bar{flex:1}
.ep-plan{white-space:pre-wrap;font-size:11px;line-height:1.85;background:var(--bg);padding:13px;border-radius:11px;border:1px solid var(--line)}
.ep-trial{border:1px solid var(--line);border-radius:14px;padding:14px;margin-bottom:10px}.ep-trial-head{display:flex;justify-content:space-between;gap:10px}.ep-trial-title{font-weight:750;font-size:13px}.ep-trial-meta{font-size:10px;color:var(--muted);margin-top:5px;line-height:1.6}
.ep-progress{display:flex;gap:5px;margin:13px 0}.ep-progress i{height:5px;flex:1;border-radius:4px;background:var(--line)}.ep-progress i.done{background:#55a47b}
.ep-score{display:flex;align-items:baseline;gap:4px;font-variant-numeric:tabular-nums}.ep-score b{font-size:25px}.ep-score small{color:var(--muted)}
.ep-callout{border:1px solid color-mix(in srgb,var(--ep-accent) 25%,var(--line));border-radius:12px;background:color-mix(in srgb,var(--ep-accent) 6%,var(--card));padding:12px;font-size:11px;line-height:1.75;margin-bottom:13px}
.ep-callout.warn{border-color:color-mix(in srgb,#c88935 40%,var(--line));background:color-mix(in srgb,#c88935 8%,var(--card))}.ep-callout b{font-weight:800}
.ep-kbd{border:1px solid var(--line);border-bottom-width:2px;border-radius:5px;padding:1px 5px;font-size:9px;background:var(--bg);color:var(--muted)}
.ep-modal{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(12,16,32,.48);backdrop-filter:blur(5px)}
.ep-dialog{width:min(720px,100%);max-height:90vh;overflow:auto;background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:18px;box-shadow:0 28px 80px rgba(0,0,0,.25);padding:20px}
.ep-dialog-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:15px}.ep-dialog-title{font-size:17px;font-weight:800}.ep-dialog-close{border:0;background:transparent;color:var(--muted);font-size:20px;cursor:pointer}
.ep-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px;padding-top:14px;border-top:1px solid var(--line)}
.ep-toast{position:fixed;right:22px;bottom:22px;z-index:10001;background:var(--text);color:var(--card);padding:10px 14px;border-radius:10px;font-size:11px;box-shadow:0 12px 30px rgba(0,0,0,.2)}
.ep-foot{display:flex;justify-content:space-between;gap:12px;color:var(--muted);font-size:10px;margin-top:18px;padding-top:13px;border-top:1px solid var(--line)}
.ep-hidden{display:none!important}
body[data-theme='night'] .ep-shell,body[data-theme='gold'] .ep-shell{box-shadow:none}body[data-theme='night'] .ep-hero,body[data-theme='gold'] .ep-hero{background:color-mix(in srgb,var(--ep-accent) 9%,var(--card))}
@media(max-width:900px){.ep-grid.cols-4{grid-template-columns:repeat(2,minmax(0,1fr))}.ep-grid.cols-3{grid-template-columns:repeat(2,minmax(0,1fr))}.ep-split{grid-template-columns:1fr}.ep-detail{position:static;max-height:none}.ep-body{padding:16px}.ep-hero{padding:20px}}
@media(max-width:560px){.ep-shell{border-radius:15px}.ep-title{font-size:22px}.ep-grid.cols-2,.ep-grid.cols-3,.ep-grid.cols-4,.ep-form-grid{grid-template-columns:1fr}.ep-body{padding:12px}.ep-filter .ep-input{max-width:none}.ep-filter .ep-select{flex:1}.ep-case-head{flex-direction:column}.ep-modal{padding:8px}.ep-dialog{padding:15px}.ep-foot{flex-direction:column}.ep-hero-actions .ep-btn{flex:1}.ep-nav{padding:8px}.ep-nav button{padding:8px 11px}}
@media(prefers-reduced-motion:reduce){.ep-root *{transition:none!important}}
`
  }

  function defaultDays(ctx) {
    let value = 3
    try { value = ctx.config('defaultDays') } catch (e) { }
    return int(value, 1, 30, 3)
  }

  function state(ctx) {
    let kept = null
    try { kept = keep(ctx, KEEP_KEY) } catch (e) { }
    let s = kept && typeof kept === 'object' ? kept : {}
    return {
      view: VIEWS.some(function (v) { return v[0] === s.view }) ? s.view : 'ward',
      selected: String(s.selected || ''), query: String(s.query || ''),
      cause: String(s.cause || ''), status: String(s.status || ''),
      subject: String(s.subject || ''), modal: '', draft: null,
      diagnosis: null, busy: false, message: ''
    }
  }

  function keepState(ctx, S) {
    try { keep(ctx, KEEP_KEY, { view: S.view, selected: S.selected, query: S.query, cause: S.cause, status: S.status, subject: S.subject }) } catch (e) { }
  }

  function icon(key) {
    let paths = {
      plus: '<path d="M12 5v14M5 12h14"/>',
      scan: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M11 8v6M8 11h6"/>',
      flask: '<path d="M9 3h6M10 3v6l-5 9c-.7 1.3.2 3 1.8 3h10.4c1.6 0 2.5-1.7 1.8-3l-5-9V3M8 15h8"/>',
      archive: '<path d="M4 7v13h16V7M3 3h18v4H3zM9 11h6"/>',
      download: '<path d="M12 3v12m-5-5 5 5 5-5M4 19v2h16v-2"/>',
      upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 19v2h16v-2"/>',
      undo: '<path d="m9 7-5 5 5 5M4 12h9a6 6 0 0 1 6 6"/>',
      arrow: '<path d="m9 5 7 7-7 7"/>',
      check: '<path d="m5 12 4 4L19 6"/>',
      close: '<path d="m6 6 12 12M18 6 6 18"/>'
    }
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[key] || paths.arrow) + '</svg>'
  }

  function btn(label, act, cls, id) {
    return '<button class="ep-btn ' + (cls || '') + '" data-ep-act="' + act + '"' + (id ? ' data-id="' + esc(id) + '"' : '') + '>' + label + '</button>'
  }

  function statusTag(c) {
    let color = c.status === 'passed' ? '#45936b' : c.status === 'recurrent' ? '#ce5e58' : c.status === 'verify' ? '#bb893c' : '#6c63d9'
    return '<span class="ep-status" style="color:' + color + '">' + esc(STATUS[c.status] || c.status) + '</span>'
  }

  function causeTag(id) {
    if (!id) return '<span class="ep-tag">未诊断</span>'
    let t = tax(id)
    return '<span class="ep-tag cause" style="--cause:' + t.color + '">' + esc(t.name) + '</span>'
  }

  function caseCard(c, db, selected) {
    let risk = recurrenceRisk(c, db)
    return '<article class="ep-case' + (selected ? ' selected' : '') + '" data-ep-select="' + esc(c.id) + '" tabindex="0">'
      + '<div class="ep-case-head"><div class="ep-case-title">' + (c.starred ? '★ ' : '') + esc(clip(c.stem, 145)) + '</div>' + statusTag(c) + '</div>'
      + '<div class="ep-case-meta">' + causeTag(c.cause) + '<span class="ep-tag">' + esc(c.subject) + '</span><span class="ep-tag">' + esc(c.topic) + '</span></div>'
      + '<div class="ep-case-foot"><span>复发 ' + c.recurrence + ' 次 · ' + fmtDate(c.updatedAt) + '</span><span class="ep-risk"><span>风险 ' + risk + '</span><span class="ep-risk-track"><i class="ep-risk-fill" style="width:' + risk + '%"></i></span></span></div></article>'
  }

  function emptyState(title, text, action) {
    return '<div class="ep-empty"><div class="ep-empty-icon">⌁</div><b>' + esc(title) + '</b><p>' + esc(text) + '</p>' + (action || '') + '</div>'
  }

  function statsHTML(a) {
    return '<div class="ep-grid cols-4">'
      + '<div class="ep-card ep-stat"><div class="ep-stat-value">' + a.active + '</div><div class="ep-stat-label">在册病例</div><div class="ep-stat-note">' + a.undiagnosed + ' 例尚未形成假设</div></div>'
      + '<div class="ep-card ep-stat"><div class="ep-stat-value">' + a.due + '</div><div class="ep-stat-label">到期复测</div><div class="ep-stat-note">复测优先于继续刷同类题</div></div>'
      + '<div class="ep-card ep-stat"><div class="ep-stat-value">' + (a.passRate == null ? '—' : a.passRate + '%') + '</div><div class="ep-stat-label">有效复测通过率</div><div class="ep-stat-note">' + a.settled + ' 次实验已结算</div></div>'
      + '<div class="ep-card ep-stat"><div class="ep-stat-value">' + (a.calibrationGap == null ? '—' : (a.calibrationGap > 0 ? '+' : '') + a.calibrationGap) + '</div><div class="ep-stat-label">预测－实际分差</div><div class="ep-stat-note">正数代表倾向过度自信</div></div></div>'
  }

  function wardHTML(db) {
    let a = analytics(db), max = Math.max(1, ...a.byCause.map(function (x) { return x.count }))
    let out = [statsHTML(a)]
    out.push('<div class="ep-grid cols-2" style="margin-top:14px"><section class="ep-card"><div class="ep-card-title">病理谱系 <small>只统计有诊断假设的病例</small></div>')
    if (!a.byCause.length) out.push(emptyState('还没有病理分布', '从错题本导入或手动建档，再补一句“当时怎么想”即可开始。', btn(icon('plus') + ' 建立第一份病例', 'new-case', 'primary')))
    else a.byCause.forEach(function (x) {
      out.push('<div class="ep-cause-row"><span>' + esc(x.name) + '</span><span class="ep-bar" style="--cause:' + x.color + '"><i style="width:' + Math.round(x.count * 100 / max) + '%"></i></span><span>' + x.count + ' 例</span></div>')
    })
    out.push('</section><section class="ep-card"><div class="ep-card-title">复测队列 <small>真实闭环比刷题数量优先</small></div>')
    let due = db.trials.filter(function (t) { return ['running', 'due'].indexOf(t.status) >= 0 }).slice(0, 5)
    if (!due.length) out.push('<div class="ep-empty" style="padding:22px"><b>暂无进行中的实验</b><p>诊断后只开一项干预，约定目标与复测日。</p></div>')
    due.forEach(function (t) {
      let c = caseOf(db, t.caseId)
      out.push('<div class="ep-case" data-ep-open-trial="' + esc(t.id) + '"><div class="ep-case-title">' + esc(t.method) + '</div><div class="ep-case-meta">' + causeTag(t.cause) + '<span class="ep-tag">目标 ' + t.target + ' 分</span><span class="ep-tag">' + esc(t.due) + ' 复测</span></div><div class="ep-case-foot"><span>' + esc(clip(c ? c.stem : '病例已删除', 65)) + '</span>' + btn('去复测', 'verify-trial', 'small', t.id) + '</div></div>')
    })
    out.push('</section></div>')
    out.push('<div class="ep-grid cols-2" style="margin-top:14px"><section class="ep-card"><div class="ep-card-title">优先处理 <small>复发 × 时间 × 未诊断</small></div><div class="ep-case-list">')
    if (!a.highRisk.length) out.push('<div class="ep-empty" style="padding:20px">暂无病例</div>')
    a.highRisk.slice(0, 4).forEach(function (c) { out.push(caseCard(c, db, false)) })
    out.push('</div></section><section class="ep-card"><div class="ep-card-title">病程时间线 <small>最近 ' + Math.min(8, a.recent.length) + ' 条</small></div><div class="ep-timeline">')
    if (!a.recent.length) out.push('<div class="ep-empty" style="padding:20px">还没有病程记录</div>')
    a.recent.slice(0, 8).forEach(function (e) { out.push('<div class="ep-event">' + esc(e.text) + '<small>' + esc(EVENT_LABEL[e.type] || e.type) + '</small><time>' + new Date(e.at).toLocaleString() + '</time></div>') })
    out.push('</div></section></div>')
    return out.join('')
  }

  function filteredCases(db, S) {
    let q = S.query.toLowerCase()
    return db.cases.filter(function (c) {
      if (S.cause && c.cause !== S.cause) return false
      if (S.status && c.status !== S.status) return false
      if (S.subject && c.subject !== S.subject) return false
      if (q && (c.stem + ' ' + c.topic + ' ' + c.note + ' ' + c.subject).toLowerCase().indexOf(q) < 0) return false
      return true
    }).sort(function (a, b) { return priority(b, db) - priority(a, db) })
  }

  function casesHTML(db, S) {
    let rows = filteredCases(db, S), subjects = uniq(db.cases.map(function (c) { return c.subject }))
    let out = ['<div class="ep-filter"><input class="ep-input" data-ep-filter="query" placeholder="搜题干、考点、笔记" value="' + esc(S.query) + '">',
      '<select class="ep-select" data-ep-filter="cause"><option value="">全部病理</option>',
      TAXONOMY.map(function (t) { return '<option value="' + t.id + '"' + (S.cause === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>' }).join(''), '</select>',
      '<select class="ep-select" data-ep-filter="status"><option value="">全部状态</option>',
      Object.keys(STATUS).map(function (k) { return '<option value="' + k + '"' + (S.status === k ? ' selected' : '') + '>' + STATUS[k] + '</option>' }).join(''), '</select>',
      '<select class="ep-select" data-ep-filter="subject"><option value="">全部科目</option>',
      subjects.map(function (x) { return '<option value="' + esc(x) + '"' + (S.subject === x ? ' selected' : '') + '>' + esc(x) + '</option>' }).join(''), '</select>',
      btn('清除筛选', 'clear-filter', 'small'), '<span class="ep-tag">' + rows.length + ' / ' + db.cases.length + '</span></div>']
    if (!rows.length) out.push(emptyState('没有符合条件的病例', db.cases.length ? '试着清除筛选，或换一个关键词。' : '从错题本批量导入会自动去重；也可以手动记录一次非题库失分。', btn('从错题本导入', 'import', 'primary')))
    else out.push('<div class="ep-case-list">' + rows.map(function (c) { return caseCard(c, db, c.id === S.selected) }).join('') + '</div>')
    return out.join('')
  }

  function detailHTML(db, S) {
    let c = caseOf(db, S.selected)
    if (!c) return '<section class="ep-card ep-detail">' + emptyState('选择一份病例', '查看证据、诊断、干预与复测历史。') + '</section>'
    let trials = trialsFor(db, c.id), diagnosis = S.diagnosis && S.diagnosis.caseId === c.id ? S.diagnosis : null
    let out = ['<section class="ep-card ep-detail"><div class="ep-card-title"><span>病例 ' + esc(c.id.slice(-8)) + '</span><span>' + statusTag(c) + '</span></div>',
      '<div class="ep-case-meta" style="margin-bottom:10px">' + causeTag(c.cause) + '<span class="ep-tag">' + esc(c.subject) + '</span><span class="ep-tag">' + esc(c.topic) + '</span></div>',
      '<div class="ep-question">' + esc(c.stem) + '</div>',
      '<div style="display:flex;gap:7px;flex-wrap:wrap;margin:11px 0">' + btn(icon('scan') + ' 诊断', 'diagnose', 'primary', c.id) + btn('开干预', 'new-trial', '', c.id) + btn('编辑', 'edit-case', 'small', c.id) + btn(c.starred ? '取消星标' : '星标', 'star-case', 'small', c.id) + btn('删除', 'delete-case', 'small danger', c.id) + '</div>']
    if (c.note) out.push('<div class="ep-callout"><b>作答过程 / 原始备注</b><br>' + esc(c.note) + '</div>')
    if (c.evidence.length) {
      out.push('<div class="ep-card-title">证据链 <small>' + c.evidence.length + ' 条</small></div>')
      c.evidence.slice().reverse().forEach(function (e) { out.push('<div class="ep-evidence">' + esc(e.text) + '<small>' + esc({ manual: '人工记录', rule: '可解释规则', ai: 'AI 辅助', import: '导入材料' }[e.source] || e.source) + ' · ' + fmtDate(e.at) + '</small></div>') })
    }
    if (diagnosis) {
      let r = diagnosis.result
      out.push('<div class="ep-callout' + (r.aiFailed ? ' warn' : '') + '"><b>' + (r.deterministic ? '离线假设排序' : 'AI 辅助诊断') + '</b><br>' + esc(r.question || '') + (r.aiFailed ? '<br><small>AI 不可用，已回退到本地规则，主流程不受影响。</small>' : '') + '</div>')
      if (r.ranked) out.push('<div class="ep-ranked">' + r.ranked.map(function (x) { return '<div class="ep-ranked-row"><span style="width:82px">' + esc(x.name) + '</span><span class="ep-bar" style="--cause:' + tax(x.id).color + '"><i style="width:' + Math.min(100, x.score * 2) + '%"></i></span><span>' + x.score + '</span></div>' }).join('') + '</div>')
    }
    out.push('<div class="ep-card-title" style="margin-top:15px">实验史 <small>' + trials.length + ' 次</small></div>')
    if (!trials.length) out.push('<div class="ep-empty" style="padding:16px">尚无干预。先形成假设，再约定一个可证伪目标。</div>')
    trials.forEach(function (t) { out.push('<div class="ep-evidence"><b>' + esc(t.method) + '</b> · ' + esc(t.status) + '<br>基线 ' + t.baseline + ' → 目标 ' + t.target + (t.result ? ' → 实测 ' + t.result.score : '') + '<small>' + esc(t.start) + ' 至 ' + esc(t.due) + '</small></div>') })
    out.push('</section>')
    return out.join('')
  }

  function labHTML(db, S) {
    return '<div class="ep-split"><div>' + casesHTML(db, S) + '</div>' + detailHTML(db, S) + '</div>'
  }

  function trialCard(t, db) {
    let c = caseOf(db, t.caseId), days = Math.max(1, diffDays(t.start, t.due)), elapsed = int(diffDays(t.start, dayKey()), 0, days, 0)
    let statusName = { planned: '未开始', running: '干预中', due: '待复测', passed: '已控制', failed: '未通过', cancelled: '已取消' }[t.status]
    let out = ['<article class="ep-trial"><div class="ep-trial-head"><div><div class="ep-trial-title">' + esc(t.method) + '</div><div class="ep-trial-meta">' + esc(clip(c ? c.stem : '病例已删除', 110)) + '</div></div>' + causeTag(t.cause) + '</div>',
      '<div class="ep-trial-meta" style="margin-top:9px">' + esc(t.start) + ' 开始 · ' + esc(t.due) + ' 复测 · ' + statusName + '</div>',
      '<div class="ep-progress">' + Array.from({ length: Math.min(10, days) }, function (_, i) { return '<i class="' + (i < elapsed ? 'done' : '') + '"></i>' }).join('') + '</div>',
      '<div class="ep-plan">' + esc(t.hypothesis) + '</div>',
      '<div class="ep-case-foot"><span>基线 ' + t.baseline + ' · 目标 ' + t.target + '</span><span>' + t.checkins.filter(function (x) { return x.done }).length + ' 次打卡</span></div>',
      '<div style="display:flex;gap:7px;margin-top:11px;flex-wrap:wrap">']
    if (['running', 'planned', 'due'].indexOf(t.status) >= 0) {
      out.push(btn('打卡', 'checkin-trial', 'small', t.id), btn(icon('check') + ' 复测结算', 'verify-trial', 'primary small', t.id), btn('取消', 'cancel-trial', 'small danger', t.id))
    } else if (t.result) {
      out.push('<span class="ep-score"><b>' + t.result.score + '</b><small>/ ' + t.target + ' 分</small></span>', btn('查看病例', 'view-case', 'small', t.caseId))
    }
    out.push('</div></article>')
    return out.join('')
  }

  function trialsHTML(db, S) {
    let groups = [
      ['active', '进行中与待复测', db.trials.filter(function (t) { return ['running', 'planned', 'due'].indexOf(t.status) >= 0 })],
      ['settled', '已结算', db.trials.filter(function (t) { return ['passed', 'failed'].indexOf(t.status) >= 0 })],
      ['cancelled', '已取消', db.trials.filter(function (t) { return t.status === 'cancelled' })]
    ]
    let out = ['<div class="ep-callout"><b>实验纪律：</b>一次只验证一个主要干预。原题重做、看着解析、求助后答对都可记录，但不能标成“已控制”。</div>']
    groups.forEach(function (g) {
      if (g[0] === 'cancelled' && !g[2].length) return
      out.push('<section class="ep-card" style="margin-bottom:14px"><div class="ep-card-title">' + g[1] + ' <small>' + g[2].length + ' 次</small></div>')
      if (!g[2].length) out.push('<div class="ep-empty" style="padding:20px">暂无记录</div>')
      else g[2].forEach(function (t) { out.push(trialCard(t, db)) })
      out.push('</section>')
    })
    return out.join('')
  }

  function archiveHTML(db) {
    let a = analytics(db), out = ['<div class="ep-grid cols-2"><section class="ep-card"><div class="ep-card-title">备份与恢复 <small>含病例、实验与病程</small></div>',
      '<p class="ep-field-hint">JSON 是完整可恢复备份；Markdown 是供打印与复盘的报告。合并恢复按病例 id 与内容指纹去重，整档恢复前会留下一次撤销快照。</p>',
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' + btn(icon('download') + ' 导出完整 JSON', 'export', 'primary') + btn('导出 Markdown 报告', 'export-md') + btn(icon('upload') + ' 导入并合并', 'import-backup') + btn('整档恢复', 'replace-backup', 'danger') + btn(icon('undo') + ' 撤销删除/覆盖', 'undo') + '</div>',
      '<input type="file" accept=".json,application/json" data-ep-file class="ep-hidden"></section>',
      '<section class="ep-card"><div class="ep-card-title">数据体检 <small>当前存储口径</small></div>',
      '<div class="ep-cause-row"><span>病例</span><span>' + db.cases.length + ' / ' + MAX_CASES + '</span><span>' + a.active + ' 活跃</span></div>',
      '<div class="ep-cause-row"><span>实验</span><span>' + db.trials.length + ' / ' + MAX_TRIALS + '</span><span>' + a.settled + ' 结算</span></div>',
      '<div class="ep-cause-row"><span>病程</span><span>' + db.events.length + ' / ' + MAX_EVENTS + '</span><span>本机同步</span></div>',
      '<div class="ep-callout" style="margin-top:15px"><b>不与错题本抢事实。</b><br>原题、答案仍从 Store.mistakes 导入；这里只保存诊断假设与干预结果。删除病例不会删除站内原错题。</div></section></div>',
      '<section class="ep-card" style="margin-top:14px"><div class="ep-card-title">完整病程 <small>' + db.events.length + ' 条</small></div><div class="ep-timeline">']
    db.events.forEach(function (e) { out.push('<div class="ep-event">' + esc(e.text) + '<small>' + esc(EVENT_LABEL[e.type] || e.type) + '</small><time>' + new Date(e.at).toLocaleString() + '</time></div>') })
    if (!db.events.length) out.push('<div class="ep-empty">暂无病程</div>')
    out.push('</div></section>')
    return out.join('')
  }

  function modalHTML(S, db, ctx) {
    if (!S.modal) return ''
    let d = S.draft || {}, body = '', title = ''
    if (S.modal === 'case') {
      title = d.id ? '编辑病例' : '手动建立病例'
      body = '<div class="ep-form-grid"><div class="ep-field"><label>科目</label><input class="ep-input" data-f="subject" value="' + esc(d.subject || '数学') + '"></div>'
        + '<div class="ep-field"><label>考点</label><input class="ep-input" data-f="topic" value="' + esc(d.topic || '') + '" placeholder="如：中值定理"></div></div>'
        + '<div class="ep-field"><label>题目或失分事件 *</label><textarea class="ep-textarea" data-f="stem" rows="5" placeholder="粘贴题干，或描述一次具体失分">' + esc(d.stem || '') + '</textarea></div>'
        + '<div class="ep-field"><label>当时怎么做、在哪一步偏离 *</label><textarea class="ep-textarea" data-f="note" rows="4" placeholder="例：看到复合函数就直接套公式，没检查内层是否为零">' + esc(d.note || '') + '</textarea><div class="ep-field-hint">这段过程比“粗心”更有诊断价值。</div></div>'
        + '<div class="ep-form-grid"><div class="ep-field"><label>正确答案（可空）</label><textarea class="ep-textarea" data-f="answer">' + esc(d.answer || '') + '</textarea></div><div class="ep-field"><label>解析（可空）</label><textarea class="ep-textarea" data-f="solution">' + esc(d.solution || '') + '</textarea></div></div>'
        + '<div class="ep-field"><label>作答前把握度：<output data-o="predicted">' + int(d.predicted, 0, 100, 50) + '%</output></label><input type="range" min="0" max="100" step="5" data-f="predicted" value="' + int(d.predicted, 0, 100, 50) + '"></div>'
    } else if (S.modal === 'trial') {
      let c = caseOf(db, d.caseId), cause = tax(c ? c.cause : 'concept-gap'), methods = INTERVENTION_LIBRARY[cause.id]
      title = '开立可证伪干预'
      body = '<div class="ep-callout"><b>' + esc(cause.name) + '</b>｜' + esc(cause.definition) + '<br><b>避免：</b>' + esc(cause.anti) + '</div>'
        + '<div class="ep-field"><label>干预方法</label><select class="ep-select" data-f="method">' + methods.map(function (m) { return '<option>' + esc(m) + '</option>' }).join('') + '</select></div>'
        + '<div class="ep-form-grid"><div class="ep-field"><label>基线分</label><input type="number" min="0" max="100" class="ep-input" data-f="baseline" value="' + int(d.baseline, 0, 100, c ? c.baselineScore : 0) + '"></div><div class="ep-field"><label>通过目标</label><input type="number" min="1" max="100" class="ep-input" data-f="target" value="80"></div>'
        + '<div class="ep-field"><label>开始日</label><input type="date" class="ep-input" data-f="start" value="' + dayKey() + '"></div><div class="ep-field"><label>复测日</label><input type="date" class="ep-input" data-f="due" value="' + addDays(dayKey(), defaultDays(ctx)) + '"></div></div>'
        + '<div class="ep-callout"><b>默认处方</b><br>' + esc(cause.prescription) + '<br><br><b>复测口径</b><br>' + esc(cause.verification) + '</div>'
    } else if (S.modal === 'verify') {
      let t = trialOf(db, d.trialId)
      if (!t) return ''
      title = '复测结算｜' + t.method
      body = '<div class="ep-callout"><b>预设目标：</b>独立同构新题达到 ' + t.target + ' 分。不要在看到结果后修改目标。</div>'
        + '<div class="ep-form-grid"><div class="ep-field"><label>复测实际得分</label><input type="number" min="0" max="100" class="ep-input" data-f="score" value="80"></div><div class="ep-field"><label>作答前预测分</label><input type="number" min="0" max="100" class="ep-input" data-f="predicted" value="80"></div></div>'
        + '<label class="ep-check"><input type="checkbox" data-f="independent" checked>没有看答案、解析，也没有获得提示</label><br>'
        + '<label class="ep-check"><input type="checkbox" data-f="newQuestion" checked>使用的是此前没做过的同构新题，不是原题重做</label>'
        + '<div class="ep-field" style="margin-top:13px"><label>复测证据与观察</label><textarea class="ep-textarea" data-f="note" placeholder="哪一步比以前顺？最早卡点是否仍在？"></textarea></div>'
    } else if (S.modal === 'import') {
      let rows = sourceMistakes(ctx).slice(0, 120)
      title = '从站内错题本取样'
      body = '<div class="ep-callout">按题目内容与来源 id 双重去重。导入只复制诊断所需材料，不修改原错题。</div>'
        + '<div style="display:grid;gap:8px;max-height:45vh;overflow:auto">' + (rows.length ? rows.map(function (m) {
          return '<label class="ep-check ep-card" style="margin:0;padding:10px"><input type="checkbox" data-import-id="' + esc(m.id || hash(m.stem || m.desc)) + '" checked><span><b>' + esc(clip(m.stem || m.desc, 115)) + '</b><br><small>' + esc(m.subject || '未分科') + ' · ' + esc(m.topicName || m.source || '站内错题') + '</small></span></label>'
        }).join('') : '<div class="ep-empty">错题本为空。可关闭此窗口后手动建档。</div>') + '</div>'
    }
    return '<div class="ep-modal" data-ep-overlay><section class="ep-dialog" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"><div class="ep-dialog-head"><div class="ep-dialog-title">' + esc(title) + '</div><button class="ep-dialog-close" data-ep-act="close-modal" aria-label="关闭">×</button></div>'
      + body + '<div class="ep-dialog-actions">' + btn('取消', 'close-modal') + (S.modal === 'verify' ? btn('按预设口径结算', 'save-verify', 'primary') : S.modal === 'import' ? btn('导入选中病例', 'save-import', 'primary') : S.modal === 'trial' ? btn('开始干预', 'save-trial', 'primary') : btn('保存病例', 'save-case', 'primary')) + '</div></section></div>'
  }

  function render(root, ctx, S) {
    let db = dbGet(ctx), content = ''
    if (S.view === 'ward') content = wardHTML(db)
    else if (S.view === 'cases') content = '<div class="ep-split"><div>' + casesHTML(db, S) + '</div>' + detailHTML(db, S) + '</div>'
    else if (S.view === 'lab') content = labHTML(db, S)
    else if (S.view === 'trials') content = trialsHTML(db, S)
    else content = archiveHTML(db)
    root.innerHTML = '<div class="ep-root"><div class="ep-shell"><header class="ep-hero"><div class="ep-eyebrow">ERROR PATHOLOGY · EVIDENCE BEFORE ANSWERS</div><h1 class="ep-title">错因病理舱</h1><p class="ep-subtitle">别再给所有失分开“粗心”这一种药。记录最早偏离点，形成可证伪的干预，用独立新题复测决定是否真的控制。</p><div class="ep-hero-actions">' + btn(icon('plus') + ' 新建病例', 'new-case', 'primary') + btn(icon('scan') + ' 错题本取样', 'import') + btn(icon('flask') + ' 查看复测', 'go-trials') + '</div></header>'
      + '<nav class="ep-nav">' + VIEWS.map(function (v) { return '<button data-ep-view="' + v[0] + '" class="' + (S.view === v[0] ? 'on' : '') + '">' + v[1] + '</button>' }).join('') + '</nav>'
      + '<main class="ep-body">' + content + '<footer class="ep-foot"><span>v' + VERSION + ' · 诊断不是定罪，复测才作数</span><span><span class="ep-kbd">Ctrl</span> + <span class="ep-kbd">Enter</span> 保存弹窗 · <span class="ep-kbd">Esc</span> 关闭</span></footer></main></div></div>'
      + modalHTML(S, db, ctx) + (S.message ? '<div class="ep-toast">' + esc(S.message) + '</div>' : '')
  }

  function formData(root) {
    let out = {}
    root.querySelectorAll('[data-f]').forEach(function (el) {
      out[el.getAttribute('data-f')] = el.type === 'checkbox' ? el.checked : el.value
    })
    return out
  }

  function saveCase(ctx, root, S) {
    let f = formData(root), d = S.draft || {}
    if (!flat(f.stem)) throw new Error('请填写题目或失分事件')
    if (!flat(f.note) && !d.id) throw new Error('请补一句当时的思路或最早卡点')
    let db = dbGet(ctx), c = d.id ? caseOf(db, d.id) : null
    if (c) {
      Object.assign(c, { subject: clip(f.subject || '未分科', 40), topic: clip(f.topic || '未标考点', 100), stem: String(f.stem).slice(0, 12000), note: String(f.note || '').slice(0, 2000), answer: String(f.answer || '').slice(0, 6000), solution: String(f.solution || '').slice(0, 10000), predicted: int(f.predicted, 0, 100, 50), updatedAt: Date.now() })
      logEvent(db, 'edit', c.id, '编辑病例材料')
    } else {
      c = normalizeCase({ id: uid('case'), subject: f.subject, topic: f.topic, stem: f.stem, note: f.note, answer: f.answer, solution: f.solution, predicted: f.predicted, evidence: [{ text: f.note, source: 'manual' }] })
      db.cases.unshift(c); logEvent(db, 'import', c.id, '手动建立病例')
    }
    S.selected = c.id; S.modal = null; S.draft = null; S.diagnosis = null
    dbSave(ctx, db)
    return c
  }

  function mount(el, ctx) {
    let S = state(ctx), destroyed = false, messageTimer = 0
    ctx.css.add(css(), NS + 'skin')
    function draw() { if (!destroyed) render(el, ctx, S) }
    function flash(text) {
      S.message = text; draw()
      clearTimeout(messageTimer)
      messageTimer = setTimeout(function () { S.message = ''; draw() }, 2300)
    }
    function goto(view) { S.view = view; S.modal = null; keepState(ctx, S); draw() }
    function runDiagnose(id) {
      let db = dbGet(ctx), c = caseOf(db, id)
      if (!c) return
      S.busy = true; S.selected = id; S.view = 'lab'; flash('正在整理诊断证据…')
      aiDiagnose(ctx, c).then(function (r) {
        if (destroyed) return
        let latest = dbGet(ctx), current = caseOf(latest, id)
        if (!current) return
        if (r.cause) { current.cause = r.cause; current.diagnosisAt = Date.now(); if (current.status === 'active') current.status = 'verify' }
        current.confidence = r.confidence
        current.evidence = current.evidence.concat(r.evidence || []).slice(-8)
        current.updatedAt = Date.now()
        logEvent(latest, 'diagnose', id, (r.cause ? '形成' + tax(r.cause).name + '假设' : '证据不足，暂不确诊') + '，置信度 ' + r.confidence + '%')
        dbSave(ctx, latest)
        S.diagnosis = { caseId: id, result: r }; S.busy = false; S.message = ''
        draw()
      })
    }
    function onClick(ev) {
      let target = ev.target
      let view = target.closest && target.closest('[data-ep-view]')
      if (view) { goto(view.getAttribute('data-ep-view')); return }
      let select = target.closest && target.closest('[data-ep-select]')
      if (select && !target.closest('[data-ep-act]')) {
        S.selected = select.getAttribute('data-ep-select'); S.diagnosis = null; keepState(ctx, S); draw(); return
      }
      let openTrial = target.closest && target.closest('[data-ep-open-trial]')
      if (openTrial && !target.closest('[data-ep-act]')) { S.view = 'trials'; draw(); return }
      let b = target.closest && target.closest('[data-ep-act]')
      if (!b) {
        if (S.modal && target.classList && target.classList.contains('ep-modal')) { S.modal = null; draw() }
        return
      }
      let act = b.getAttribute('data-ep-act'), id = b.getAttribute('data-id'), db
      try {
        if (act === 'new-case') { S.modal = 'case'; S.draft = { predicted: 50 }; draw() }
        else if (act === 'edit-case') { let c = caseOf(dbGet(ctx), id); S.modal = 'case'; S.draft = clone(c); draw() }
        else if (act === 'close-modal') { S.modal = null; S.draft = null; draw() }
        else if (act === 'save-case') { saveCase(ctx, el, S); keepState(ctx, S); draw() }
        else if (act === 'import') { S.modal = 'import'; S.draft = {}; draw() }
        else if (act === 'save-import') {
          let ids = Array.from(el.querySelectorAll('[data-import-id]:checked')).map(function (x) { return x.getAttribute('data-import-id') })
          let r = importMistakes(ctx, ids); S.modal = null; S.view = 'cases'; flash('新增 ' + r.added + ' 例，去重跳过 ' + r.skipped + ' 例')
        }
        else if (act === 'diagnose') runDiagnose(id)
        else if (act === 'new-trial') { S.modal = 'trial'; S.draft = { caseId: id || S.selected }; draw() }
        else if (act === 'save-trial') {
          let f = formData(el); f.caseId = S.draft.caseId
          db = dbGet(ctx); createTrial(db, f); dbSave(ctx, db); S.modal = null; S.view = 'trials'; draw()
        }
        else if (act === 'verify-trial') { S.modal = 'verify'; S.draft = { trialId: id }; draw() }
        else if (act === 'save-verify') {
          let f = formData(el); db = dbGet(ctx); let r = verifyTrial(db, S.draft.trialId, f); dbSave(ctx, db); S.modal = null
          flash(r.passed ? '复测达标：这次干预得到一次支持' : r.valid ? '未达目标：保留记录，调整假设' : '记录已保存，但本次不算有效复测')
        }
        else if (act === 'checkin-trial') {
          db = dbGet(ctx); let t = trialOf(db, id); if (!t) return
          let today = dayKey(), row = t.checkins.find(function (x) { return x.day === today })
          if (row) row.done = !row.done; else t.checkins.push({ day: today, done: true, note: '', at: Date.now() })
          dbSave(ctx, db); draw()
        }
        else if (act === 'cancel-trial') {
          db = dbGet(ctx); let t = trialOf(db, id); if (t) { t.status = 'cancelled'; let c = caseOf(db, t.caseId); if (c) c.status = 'active'; dbSave(ctx, db); draw() }
        }
        else if (act === 'go-trials') goto('trials')
        else if (act === 'view-case') { S.selected = id; goto('lab') }
        else if (act === 'star-case') { db = dbGet(ctx); let c = caseOf(db, id); c.starred = !c.starred; c.updatedAt = Date.now(); dbSave(ctx, db); draw() }
        else if (act === 'delete-case') {
          confirm(ctx, '删除这份病例？', '会同时删除关联实验，但不删除站内原错题。操作后可在“复盘与备份”撤销一次。', function () { removeCase(ctx, id); S.selected = ''; flash('病例已删除，可撤销一次') })
        }
        else if (act === 'clear-filter') { S.query = ''; S.cause = ''; S.status = ''; S.subject = ''; keepState(ctx, S); draw() }
        else if (act === 'export') { download(ctx, '错因病理舱_' + dayKey() + '.json', archiveJSON(ctx)); flash('完整备份已导出') }
        else if (act === 'export-md') { download(ctx, '错因病理报告_' + dayKey() + '.md', markdownReport(dbGet(ctx)), 'text/markdown;charset=utf-8'); flash('复盘报告已导出') }
        else if (act === 'import-backup' || act === 'replace-backup') {
          let file = el.querySelector('[data-ep-file]'); file.setAttribute('data-mode', act === 'replace-backup' ? 'replace' : 'merge'); file.click()
        }
        else if (act === 'undo') { undo(ctx); flash('已恢复到上一次删除或覆盖之前') }
      } catch (e) { flash((e && e.message) || String(e)) }
    }
    function onInput(ev) {
      let f = ev.target && ev.target.getAttribute('data-ep-filter')
      if (!f) return
      S[f] = ev.target.value; keepState(ctx, S)
      if (ev.target.tagName === 'INPUT' && ev.target.type !== 'select-one') {
        let pos = ev.target.selectionStart
        draw()
        let next = el.querySelector('[data-ep-filter="' + f + '"]')
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos) } catch (e) { } }
      } else draw()
    }
    function onChange(ev) {
      if (ev.target && ev.target.matches('[data-ep-file]')) {
        let file = ev.target.files && ev.target.files[0], mode = ev.target.getAttribute('data-mode') || 'merge'
        if (!file) return
        let reader = new FileReader()
        reader.onload = function () {
          try {
            if (mode === 'replace') confirm(ctx, '整档恢复？', '当前病例库会被备份替换；先自动保留一次撤销快照。', function () { restoreJSON(ctx, String(reader.result), 'replace'); flash('整档恢复完成') })
            else { restoreJSON(ctx, String(reader.result), 'merge'); flash('备份已按 id 与内容指纹合并') }
          } catch (e) { flash('恢复失败：' + ((e && e.message) || e)) }
          ev.target.value = ''
        }
        reader.onerror = function () { flash('文件读取失败') }
        reader.readAsText(file)
      }
      if (ev.target && ev.target.matches('[data-ep-filter]')) onInput(ev)
    }
    function onKey(ev) {
      if (ev.key === 'Escape' && S.modal) { S.modal = null; S.draft = null; draw(); return }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && S.modal) {
        ev.preventDefault()
        let act = S.modal === 'case' ? 'save-case' : S.modal === 'trial' ? 'save-trial' : S.modal === 'verify' ? 'save-verify' : 'save-import'
        let button = el.querySelector('[data-ep-act="' + act + '"]'); if (button) button.click()
      }
      if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.matches('[data-ep-select]')) {
        ev.preventDefault(); S.selected = ev.target.getAttribute('data-ep-select'); draw()
      }
    }
    el.addEventListener('click', onClick)
    el.addEventListener('input', onInput)
    el.addEventListener('change', onChange)
    el.addEventListener('keydown', onKey)
    draw()
    return function () {
      destroyed = true; clearTimeout(messageTimer)
      el.removeEventListener('click', onClick)
      el.removeEventListener('input', onInput)
      el.removeEventListener('change', onChange)
      el.removeEventListener('keydown', onKey)
      try { ctx.css.remove(NS + 'skin') } catch (e) { }
      el.innerHTML = ''
    }
  }

  function init(ctx) {
    try {
      ctx.ai.registerCtx({ ctx: AI_CTX, name: '错因病理诊断', def: { think: 'medium', temperature: 0.15, maxTokens: 1800 } })
    } catch (e) { }
  }

  let api = {
    id: PID,
    name: '错因病理舱',
    version: VERSION,
    author: '鸦荔扩展',
    desc: '从错题本取样，以证据形成错因假设，开立可证伪干预并用独立新题复测；含病理谱系、复发风险、置信度校准、实验档案与完整备份。',
    init: init,
    tools: [
      { id: PID, title: '错因病理舱', icon: 'flask', mount: mount },
      {
        id: 'overview', title: '病理概览',
        ai: {
          desc: '读取错因病例、主要病理分布、到期复测和有效复测通过率',
          params: {}, effect: 'read', example: {},
          run: function (_args, ctx) { let a = analytics(dbGet(ctx)); return { summary: { active: a.active, undiagnosed: a.undiagnosed, due: a.due, passRate: a.passRate, calibrationGap: a.calibrationGap }, causes: a.byCause, highRisk: a.highRisk.map(function (c) { return { id: c.id, topic: c.topic, cause: c.cause, recurrence: c.recurrence, status: c.status } }) } }
        }
      },
      {
        id: 'diagnose', title: '诊断病例',
        ai: {
          desc: '对指定病例运行可解释本地诊断，返回候选错因和证据问题，不自动改库',
          params: { caseId: { type: 'string', required: true } }, effect: 'read', timeoutMs: 10000,
          example: { caseId: '病例 id' },
          run: function (args, ctx) {
            let c = caseOf(dbGet(ctx), String(args.caseId || ''))
            if (!c) return { ok: false, error: '病例不存在' }
            return { caseId: c.id, diagnosis: diagnoseLocal(c), caution: '这是假设排序，必须经复测验证' }
          }
        }
      },
      {
        id: 'record_verification', title: '记录复测',
        ai: {
          desc: '按预设目标结算一次干预实验；独立新题未满足时不会标成已控制',
          params: {
            trialId: { type: 'string', required: true }, score: { type: 'number', required: true },
            predicted: { type: 'number' }, independent: { type: 'boolean' }, newQuestion: { type: 'boolean' }, note: { type: 'string' }
          },
          effect: 'write', timeoutMs: 10000,
          example: { trialId: '实验 id', score: 85, predicted: 80, independent: true, newQuestion: true },
          run: function (args, ctx) {
            let db = dbGet(ctx), r = verifyTrial(db, String(args.trialId || ''), args)
            dbSave(ctx, db)
            return { ok: true, passed: r.passed, valid: r.valid, caseStatus: r.case.status, trial: r.trial }
          }
        }
      }
    ],
    skills: [{
      trigger: '错因诊断',
      title: '证据化错因诊断与干预',
      uses: ['app.plugin.error_pathology.overview', 'app.plugin.error_pathology.diagnose', 'app.plugin.error_pathology.record_verification'],
      prompt: '用户追问为什么反复错时，先读病理概览；对具体病例调用诊断工具。只把结果称为假设，必须追问当时思路与最早偏离点。开立干预后约定独立新题复测，不用“粗心”作终点。记录复测是写操作，必须先向用户确认实验 id、得分和独立性。'
    }],
    queries: [
      { key: 'ep-summary', label: '错因病理概览', run: function (ctx) { return analytics(dbGet(ctx)) } },
      { key: 'ep-due', label: '到期复测', run: function (ctx) { return dbGet(ctx).trials.filter(function (t) { return ['running', 'due'].indexOf(t.status) >= 0 && diffDays(dayKey(), t.due) <= 0 }).map(function (t) { return { trialId: t.id, caseId: t.caseId, method: t.method, target: t.target, due: t.due } }) } }
    ],
    services: {
      importMistakes: function (ctx, ids) { let r = importMistakes(ctx, ids); return { added: r.added, skipped: r.skipped } },
      diagnose: function (ctx, caseId) { let c = caseOf(dbGet(ctx), caseId); return c ? diagnoseLocal(c) : null }
    },
    config: [
      { key: 'defaultDays', label: '默认复测间隔（天）', type: 'number', default: 3 }
    ]
  }

  if (typeof window !== 'undefined' && window.__YALI_EXT_DEBUG__) {
    window.__errorPathologyInternals = {
      VERSION: VERSION, TAXONOMY: TAXONOMY, normalizeCase: normalizeCase, normalizeTrial: normalizeTrial,
      diagnoseLocal: diagnoseLocal, buildPlan: buildPlan, createTrial: createTrial, verifyTrial: verifyTrial,
      importMistakes: importMistakes, analytics: analytics, caseSimilarity: caseSimilarity,
      archiveJSON: archiveJSON, restoreJSON: restoreJSON, markdownReport: markdownReport,
      dbGet: dbGet, dbSave: dbSave, blankDb: blankDb, dayKey: dayKey, addDays: addDays
    }
  }

  PluginBus.register(api)
})()
