/* past-paper-radar.plugin.js — 真题情报局 v1.0.0
 *
 * 目标不是“预测今年必考”，而是回答三件可核验的事：
 * ① 我的样本到底覆盖了哪些考点；② 覆盖是否只集中在某几年；③ 下一轮复习先补哪块。
 * 所有排名都可展开看公式与样本；样本不足会明示，年份无法识别绝不偷偷编造。
 */
;(function () {
  'use strict'

  let VERSION = '1.0.0'
  let PID = 'past-paper-radar'
  let NS = 'pr-'
  let DB_KEY = 'prDatabase'
  let KEEP_KEY = 'prWorkspace'
  let UNDO_KEY = 'prUndo'
  let AI_CTX = 'plugin.past-paper-radar.classify'
  let MAX_QUESTIONS = 4000
  let MAX_PLANS = 120
  let MAX_SOURCES = 500

  let VIEWS = [
    ['overview', '情报总览'],
    ['library', '真题样本库'],
    ['radar', '考点雷达'],
    ['blueprint', '复习蓝本'],
    ['data', '来源与备份']
  ]

  /* 内置的是编辑起点，不宣称覆盖任何院校最新大纲；用户可增删、改名、调权重。 */
  let SYLLABUS = {
    math: [
      ['limits', '极限与连续', '高等数学', 8],
      ['derivative', '导数与微分', '高等数学', 8],
      ['mean-value', '微分中值定理', '高等数学', 9],
      ['integral', '一元积分', '高等数学', 10],
      ['integral-app', '定积分应用', '高等数学', 7],
      ['multi-derivative', '多元微分', '高等数学', 8],
      ['multi-integral', '重积分', '高等数学', 8],
      ['series', '无穷级数', '高等数学', 7],
      ['ode', '常微分方程', '高等数学', 7],
      ['vector-space', '向量与线性方程组', '线性代数', 8],
      ['matrix', '矩阵与秩', '线性代数', 8],
      ['eigen', '特征值与相似', '线性代数', 9],
      ['quadratic', '二次型', '线性代数', 7],
      ['probability', '随机事件与概率', '概率统计', 7],
      ['random-variable', '随机变量及分布', '概率统计', 8],
      ['multi-random', '多维随机变量', '概率统计', 8],
      ['数字特征', '数字特征与极限定理', '概率统计', 7],
      ['statistics', '数理统计与估计', '概率统计', 7]
    ],
    english: [
      ['reading-detail', '阅读事实细节', '阅读理解', 9],
      ['reading-infer', '阅读推理判断', '阅读理解', 9],
      ['reading-attitude', '观点态度', '阅读理解', 7],
      ['reading-main', '主旨要义', '阅读理解', 8],
      ['reading-vocab', '词义猜测', '阅读理解', 6],
      ['reading-structure', '篇章结构', '阅读理解', 7],
      ['cloze-logic', '完形逻辑衔接', '完形填空', 7],
      ['cloze-collocation', '完形搭配辨析', '完形填空', 7],
      ['newtype-order', '新题型排序', '新题型', 7],
      ['newtype-heading', '新题型标题匹配', '新题型', 6],
      ['translation-split', '翻译长句拆分', '翻译', 8],
      ['translation-reference', '翻译指代还原', '翻译', 7],
      ['writing-task', '写作任务回应', '写作', 9],
      ['writing-coherence', '写作连贯衔接', '写作', 8],
      ['writing-language', '写作语言质量', '写作', 8]
    ],
    politics: [
      ['marx-principle', '马原基本原理', '马克思主义基本原理', 9],
      ['marx-economy', '政治经济学', '马克思主义基本原理', 7],
      ['marx-science', '科学社会主义', '马克思主义基本原理', 5],
      ['mao-theory', '毛泽东思想', '毛中特', 7],
      ['china-theory', '中国特色社会主义理论', '毛中特', 9],
      ['history-old', '近代史旧民主主义革命', '中国近现代史纲要', 6],
      ['history-new', '新民主主义革命', '中国近现代史纲要', 8],
      ['history-construction', '社会主义建设与改革', '中国近现代史纲要', 7],
      ['morality', '思想道德与法治', '思修法治', 7],
      ['current-affairs', '形势与政策', '当代', 8]
    ],
    '408': [
      ['ds-linear', '线性表', '数据结构', 7],
      ['ds-tree', '树与二叉树', '数据结构', 9],
      ['ds-graph', '图', '数据结构', 9],
      ['ds-search', '查找', '数据结构', 7],
      ['ds-sort', '排序', '数据结构', 8],
      ['co-number', '数据的机器表示', '计算机组成原理', 7],
      ['co-memory', '存储系统', '计算机组成原理', 9],
      ['co-cpu', '中央处理器', '计算机组成原理', 9],
      ['co-bus', '总线与输入输出', '计算机组成原理', 7],
      ['os-process', '进程与线程', '操作系统', 9],
      ['os-schedule', '处理机调度', '操作系统', 8],
      ['os-sync', '同步与互斥', '操作系统', 9],
      ['os-memory', '内存管理', '操作系统', 9],
      ['os-file', '文件与设备管理', '操作系统', 7],
      ['cn-architecture', '网络体系结构', '计算机网络', 6],
      ['cn-link', '数据链路层', '计算机网络', 8],
      ['cn-network', '网络层', '计算机网络', 9],
      ['cn-transport', '传输层', '计算机网络', 9],
      ['cn-application', '应用层', '计算机网络', 6]
    ],
    custom: []
  }

  let QUESTION_TYPES = ['单选', '多选', '填空', '解答', '计算', '证明', '阅读', '翻译', '写作', '其他']
  let STATUS = { unreviewed: '未复核', verified: '已复核', excluded: '不计入' }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function flat(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  function clip(s, n) { s = flat(s); return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s }
  function num(v, d) { let n = Number(v); return isFinite(n) ? n : (d == null ? 0 : d) }
  function clamp(v, a, b, d) { return Math.max(a, Math.min(b, num(v, d == null ? a : d))) }
  function int(v, a, b, d) { return Math.round(clamp(v, a, b, d)) }
  function sum(a, fn) { return (a || []).reduce(function (s, x, i) { return s + num(fn ? fn(x, i) : x, 0) }, 0) }
  function average(a) { return a && a.length ? sum(a) / a.length : 0 }
  function uniq(a) { return Array.from(new Set((a || []).map(String).filter(Boolean))) }
  function safeArray(v) { return Array.isArray(v) ? v : [] }
  function clone(v) { try { return JSON.parse(JSON.stringify(v)) } catch (e) { return null } }
  function uid(p) { return p + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }
  function hash(s) { let h = 2166136261; s = String(s || ''); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(36) }
  function pad(n) { return n < 10 ? '0' + n : String(n) }
  function dayKey(t) { let d = t == null ? new Date() : new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) }
  function pct(a, b) { return b ? Math.round(a * 1000 / b) / 10 : 0 }
  function toast(ctx, text, level) { try { ctx.Toast.show(String(text), level || 'info', 3200) } catch (e) { } }
  function sortDesc(a, fn) { return (a || []).slice().sort(function (x, y) { return fn(y) - fn(x) }) }

  function blankDb() {
    return { schema: 1, questions: [], plans: [], sources: [], customTopics: [], settings: { halfLife: 4, recentYear: new Date().getFullYear(), targetHours: 20, minSamples: 3 }, updatedAt: Date.now() }
  }

  function normalizeQuestion(q) {
    if (!q || typeof q !== 'object') return null
    let stem = String(q.stem || q.question || q.desc || '').slice(0, 15000)
    if (!flat(stem)) return null
    let year = int(q.year, 0, 2200, 0)
    if (year < 1980 || year > 2100) year = 0
    let subject = String(q.subject || 'math')
    if (!SYLLABUS[subject]) subject = 'custom'
    return {
      id: String(q.id || uid('q')).slice(0, 90),
      sourceId: String(q.sourceId || '').slice(0, 100),
      fingerprint: String(q.fingerprint || hash(stem + '|' + year + '|' + (q.paper || ''))).slice(0, 100),
      stem: stem,
      answer: String(q.answer || '').slice(0, 5000),
      solution: String(q.solution || '').slice(0, 8000),
      subject: subject,
      paper: clip(q.paper || q.examTitle || '未命名真题', 180),
      year: year,
      topicId: String(q.topicId || '').slice(0, 90),
      topicName: clip(q.topicName || q.topic || '未标考点', 120),
      chapter: clip(q.chapter || '未分章', 100),
      type: QUESTION_TYPES.indexOf(q.type) >= 0 ? q.type : '其他',
      difficulty: int(q.difficulty ?? q.diff, 1, 5, 3),
      score: clamp(q.score, 0, 100, 2),
      source: clip(q.source || '手动录入', 180),
      sourceUrl: String(q.sourceUrl || '').slice(0, 500),
      status: Object.keys(STATUS).indexOf(q.status) >= 0 ? q.status : 'unreviewed',
      mastery: q.mastery == null ? null : int(q.mastery, 0, 100, 0),
      attempts: int(q.attempts, 0, 999, 0),
      correct: int(q.correct, 0, 999, 0),
      tags: uniq(safeArray(q.tags).map(function (x) { return clip(x, 30) })).slice(0, 16),
      notes: String(q.notes || '').slice(0, 1600),
      createdAt: num(q.createdAt, Date.now()),
      updatedAt: num(q.updatedAt, Date.now())
    }
  }

  function normalizePlan(p) {
    if (!p || typeof p !== 'object') return null
    return {
      id: String(p.id || uid('plan')).slice(0, 90),
      name: clip(p.name || '复习蓝本', 120),
      createdAt: num(p.createdAt, Date.now()),
      hours: clamp(p.hours, 1, 1000, 20),
      mode: ['balanced', 'gap', 'recent', 'mastery'].indexOf(p.mode) >= 0 ? p.mode : 'balanced',
      items: safeArray(p.items).slice(0, 100).map(function (x) {
        return { topicId: String(x.topicId || ''), topicName: clip(x.topicName, 120), minutes: int(x.minutes, 5, 10000, 30), reason: clip(x.reason, 240), questionIds: safeArray(x.questionIds).slice(0, 40).map(String) }
      }),
      done: safeArray(p.done).map(String),
      note: String(p.note || '').slice(0, 1200)
    }
  }

  function dbGet(ctx) {
    let raw = null
    try { raw = ctx.data(DB_KEY) } catch (e) { }
    if (!raw || typeof raw !== 'object') return blankDb()
    let settings = Object.assign(blankDb().settings, raw.settings || {})
    settings.halfLife = clamp(settings.halfLife, 1, 20, 4)
    settings.recentYear = int(settings.recentYear, 1980, 2100, new Date().getFullYear())
    settings.targetHours = clamp(settings.targetHours, 1, 500, 20)
    settings.minSamples = int(settings.minSamples, 1, 50, 3)
    return {
      schema: 1,
      questions: safeArray(raw.questions).map(normalizeQuestion).filter(Boolean).slice(0, MAX_QUESTIONS),
      plans: safeArray(raw.plans).map(normalizePlan).filter(Boolean).slice(0, MAX_PLANS),
      sources: safeArray(raw.sources).slice(0, MAX_SOURCES).map(function (s) { return { id: String(s.id || uid('src')), name: clip(s.name, 180), kind: clip(s.kind || '导入', 40), at: num(s.at, Date.now()), count: int(s.count, 0, MAX_QUESTIONS, 0), note: clip(s.note, 200) } }),
      customTopics: safeArray(raw.customTopics).slice(0, 300).map(function (t) { return { id: String(t.id || uid('topic')), name: clip(t.name, 120), chapter: clip(t.chapter || '自定义', 100), weight: clamp(t.weight, 1, 10, 5), subject: 'custom' } }),
      settings: settings,
      updatedAt: num(raw.updatedAt, Date.now())
    }
  }

  function dbSave(ctx, db) {
    db.updatedAt = Date.now()
    db.questions = db.questions.slice(0, MAX_QUESTIONS)
    db.plans = db.plans.slice(0, MAX_PLANS)
    db.sources = db.sources.slice(0, MAX_SOURCES)
    ctx.data(DB_KEY, db)
    return db
  }

  function topicsFor(db, subject) {
    let base = safeArray(SYLLABUS[subject]).map(function (t) { return { id: t[0], name: t[1], chapter: t[2], weight: t[3], subject: subject, custom: false } })
    if (subject === 'custom') base = base.concat(db.customTopics.map(function (t) { return Object.assign({ custom: true }, t) }))
    let named = {}
    db.questions.forEach(function (q) {
      if (q.subject !== subject || !q.topicId) return
      named[q.topicId] = { id: q.topicId, name: q.topicName, chapter: q.chapter, weight: 5, subject: subject, custom: true }
    })
    base.forEach(function (t) { named[t.id] = t })
    return Object.keys(named).map(function (k) { return named[k] })
  }

  function topicIndex(db, subject) {
    let idx = {}
    topicsFor(db, subject).forEach(function (t) { idx[t.id] = t })
    return idx
  }

  function inferYear(text) {
    let m = /(?:19|20)\d{2}/.exec(String(text || ''))
    if (!m) return 0
    let y = num(m[0], 0)
    return y >= 1980 && y <= 2100 ? y : 0
  }

  function keep(ctx, key, value) {
    let slot = ctx.keep, write = arguments.length >= 3
    if (slot && typeof slot.get === 'function') return write ? slot.set(key, value) : slot.get(key)
    if (typeof slot === 'function') return write ? slot(key, value) : slot(key)
    return null
  }

  function storeQuestions(ctx) {
    let out = []
    try {
      let st = ctx.Store.get() || {}
      safeArray(st.quizBank).forEach(function (q, i) {
        if (!q || !flat(q.stem)) return
        let paper = q.examTitle || q.paperTitle || '题库收藏'
        let year = inferYear(q.year || paper + ' ' + (q.source || ''))
        out.push(normalizeQuestion({
          sourceId: 'bank:' + (q.id || i), stem: q.stem, answer: q.answer, solution: q.solution,
          subject: SYLLABUS[q.subject] ? q.subject : 'custom', paper: paper, year: year,
          topicId: q.topicId || '', topicName: q.topicName || '未标考点', type: q.type,
          difficulty: q.diff, source: '站内题库', notes: q.note || ''
        }))
      })
      let exams = st.sprintData && safeArray(st.sprintData.mockExams)
      exams.forEach(function (exam, ei) {
        let paper = exam.title || exam.name || ('题卷 ' + (ei + 1)), year = inferYear(exam.year || paper)
        safeArray(exam.questions || exam.qList || exam.list).forEach(function (q, qi) {
          if (!q || !flat(q.stem || q.question || q.desc)) return
          out.push(normalizeQuestion({
            sourceId: 'paper:' + (exam.id || ei) + ':' + (q.id || qi), stem: q.stem || q.question || q.desc,
            answer: Array.isArray(q.answer) ? q.answer.join('、') : q.answer, solution: q.solution || q.analysis,
            subject: SYLLABUS[q.subject || exam.subject] ? (q.subject || exam.subject) : 'custom',
            paper: paper, year: year, topicId: q.topicId || '', topicName: q.topicName || q.topic || '未标考点',
            chapter: q.chapter, type: q.type, difficulty: q.difficulty || q.diff, score: q.score || q.value,
            source: '站内题卷'
          }))
        })
      })
    } catch (e) { }
    return out.filter(Boolean)
  }

  function importStore(ctx) {
    let db = dbGet(ctx), seen = {}, added = 0, skipped = 0, unknownYear = 0
    db.questions.forEach(function (q) { seen[q.fingerprint] = true; if (q.sourceId) seen['id:' + q.sourceId] = true })
    storeQuestions(ctx).forEach(function (q) {
      if (seen[q.fingerprint] || (q.sourceId && seen['id:' + q.sourceId])) { skipped++; return }
      seen[q.fingerprint] = true; if (q.sourceId) seen['id:' + q.sourceId] = true
      if (!q.year) unknownYear++
      db.questions.push(q); added++
    })
    db.sources.unshift({ id: uid('src'), name: '站内题库与题卷', kind: '只读导入', at: Date.now(), count: added, note: '跳过 ' + skipped + '，年份待补 ' + unknownYear })
    dbSave(ctx, db)
    return { added: added, skipped: skipped, unknownYear: unknownYear, db: db }
  }

  function activeQuestions(db, subject) {
    return db.questions.filter(function (q) { return q.status !== 'excluded' && (!subject || q.subject === subject) })
  }

  function knownYearQuestions(db, subject) {
    return activeQuestions(db, subject).filter(function (q) { return q.year > 0 })
  }

  function yearRange(db, subject) {
    let years = uniq(knownYearQuestions(db, subject).map(function (q) { return q.year })).map(Number).sort(function (a, b) { return a - b })
    return years.length ? { min: years[0], max: years[years.length - 1], years: years } : { min: 0, max: 0, years: [] }
  }

  function recencyWeight(year, settings) {
    if (!year) return 0.35
    let age = Math.max(0, settings.recentYear - year)
    return Math.pow(0.5, age / Math.max(1, settings.halfLife))
  }

  function masteryEstimate(q) {
    if (q.mastery != null) return q.mastery / 100
    if (!q.attempts) return null
    /* Beta(2,2) 平滑：一次全对不等于 100%，一次全错不等于 0%。 */
    return (clamp(q.correct, 0, q.attempts, 0) + 2) / (q.attempts + 4)
  }

  function radar(db, subject, options) {
    let opts = Object.assign({ mode: 'balanced' }, options || {})
    let idx = topicIndex(db, subject), all = activeQuestions(db, subject)
    let maxYear = yearRange(db, subject).max || db.settings.recentYear
    return topicsFor(db, subject).map(function (t) {
      let rows = all.filter(function (q) { return q.topicId === t.id })
      let years = uniq(rows.filter(function (q) { return q.year }).map(function (q) { return q.year })).map(Number)
      let weighted = sum(rows, function (q) { return recencyWeight(q.year, db.settings) * Math.max(1, q.score) })
      let raw = sum(rows, function (q) { return Math.max(1, q.score) })
      let recent = rows.filter(function (q) { return q.year && q.year >= maxYear - Math.max(1, db.settings.halfLife) })
      let old = rows.filter(function (q) { return q.year && q.year < maxYear - Math.max(1, db.settings.halfLife) })
      let masteryRows = rows.map(masteryEstimate).filter(function (x) { return x != null })
      let mastery = masteryRows.length ? average(masteryRows) : null
      let coverage = rows.length ? 1 : 0
      let persistence = years.length ? years.length / Math.max(1, yearRange(db, subject).years.length) : 0
      let momentum = rows.length ? (sum(recent, function (q) { return Math.max(1, q.score) }) + 0.5) / (sum(old, function (q) { return Math.max(1, q.score) }) + 0.5) : 0
      let frequencyScore = Math.min(100, Math.round(weighted * 8))
      let gapScore = rows.length ? 0 : 100
      let masteryScore = mastery == null ? 45 : Math.round((1 - mastery) * 100)
      let sampleConfidence = int(25 + Math.min(45, rows.length * 8) + Math.min(30, years.length * 7), 0, 100, 0)
      let priority = t.weight * 7 + frequencyScore * 0.26 + gapScore * 0.32 + masteryScore * 0.24 + persistence * 16
      if (opts.mode === 'gap') priority = t.weight * 8 + gapScore * 0.75 + persistence * 20
      if (opts.mode === 'recent') priority = t.weight * 5 + frequencyScore * 0.65 + Math.min(30, momentum * 12)
      if (opts.mode === 'mastery') priority = t.weight * 6 + masteryScore * 0.65 + (rows.length ? 12 : 0)
      let reason = []
      if (!rows.length) reason.push('当前样本零覆盖')
      if (years.length) reason.push('见于 ' + years.length + ' 个年份')
      if (mastery != null) reason.push('平滑掌握度 ' + Math.round(mastery * 100) + '%')
      if (recent.length) reason.push('近期样本 ' + recent.length + ' 道')
      return {
        id: t.id, name: t.name, chapter: t.chapter, weight: t.weight,
        count: rows.length, score: raw, weightedScore: Math.round(weighted * 100) / 100,
        years: years.sort(function (a, b) { return a - b }), firstYear: years.length ? Math.min.apply(null, years) : 0,
        lastYear: years.length ? Math.max.apply(null, years) : 0,
        persistence: Math.round(persistence * 100), momentum: Math.round(momentum * 100) / 100,
        mastery: mastery == null ? null : Math.round(mastery * 100),
        frequencyScore: frequencyScore, gapScore: gapScore, priority: Math.round(priority * 10) / 10,
        sampleConfidence: sampleConfidence, insufficient: rows.length < db.settings.minSamples,
        reason: reason.join('；') || '样本已覆盖，等待补充掌握度', questionIds: rows.map(function (q) { return q.id })
      }
    }).sort(function (a, b) { return b.priority - a.priority })
  }

  function yearTrend(db, subject) {
    let rows = knownYearQuestions(db, subject), years = yearRange(db, subject).years
    return years.map(function (y) {
      let qs = rows.filter(function (q) { return q.year === y })
      let topics = uniq(qs.filter(function (q) { return q.topicId }).map(function (q) { return q.topicId }))
      return { year: y, count: qs.length, score: sum(qs, function (q) { return q.score }), topics: topics.length, verified: qs.filter(function (q) { return q.status === 'verified' }).length }
    })
  }

  function cooccurrence(db, subject, limit) {
    let groups = {}
    activeQuestions(db, subject).forEach(function (q) {
      let key = q.paper + '|' + q.year
      if (!groups[key]) groups[key] = new Set()
      if (q.topicId) groups[key].add(q.topicId)
    })
    let edges = {}, idx = topicIndex(db, subject)
    Object.keys(groups).forEach(function (key) {
      let ts = Array.from(groups[key])
      for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
        let a = ts[i], b = ts[j], ek = a < b ? a + '|' + b : b + '|' + a
        if (!edges[ek]) edges[ek] = { a: a, b: b, count: 0 }
        edges[ek].count++
      }
    })
    return Object.keys(edges).map(function (k) {
      let e = edges[k]
      return { a: e.a, b: e.b, aName: idx[e.a] ? idx[e.a].name : e.a, bName: idx[e.b] ? idx[e.b].name : e.b, count: e.count }
    }).sort(function (a, b) { return b.count - a.count }).slice(0, limit || 20)
  }

  function analytics(db, subject) {
    let rows = activeQuestions(db, subject), known = rows.filter(function (q) { return q.year }), verified = rows.filter(function (q) { return q.status === 'verified' })
    let r = radar(db, subject), covered = r.filter(function (t) { return t.count > 0 })
    let years = yearRange(db, subject)
    return {
      questions: rows.length, knownYear: known.length, unknownYear: rows.length - known.length,
      verified: verified.length, verificationRate: pct(verified.length, rows.length),
      papers: uniq(rows.map(function (q) { return q.paper + '|' + q.year })).length,
      years: years.years.length, range: years,
      topics: r.length, covered: covered.length, gaps: r.length - covered.length,
      coverageRate: pct(covered.length, r.length), insufficient: r.filter(function (t) { return t.insufficient }).length,
      highPriority: r.slice(0, 8), trend: yearTrend(db, subject), edges: cooccurrence(db, subject, 10)
    }
  }

  function makeBlueprint(db, subject, options) {
    let opts = Object.assign({ hours: db.settings.targetHours, mode: 'balanced', count: 8 }, options || {})
    let ranked = radar(db, subject, { mode: opts.mode }).filter(function (t) { return t.count > 0 || opts.mode !== 'mastery' })
    let minutesTotal = Math.round(clamp(opts.hours, 0.25, 500, 20) * 60)
    /* 每个考点至少 15 分钟；预算不足时减少考点，而不是造出 0 / 负分钟。 */
    let capacity = Math.max(1, Math.floor(minutesTotal / 15))
    let selected = ranked.slice(0, Math.min(int(opts.count, 1, 30, 8), capacity))
    if (!selected.length) throw new Error('当前科目没有可用考点')
    let totalWeight = sum(selected, function (t) { return Math.max(1, t.priority) })
    let base = selected.length * 15, remaining = minutesTotal - base, allocated = 0
    let items = selected.map(function (t, i) {
      let mins = 15 + (i === selected.length - 1 ? remaining - allocated : Math.round(remaining * Math.max(1, t.priority) / totalWeight))
      allocated += mins - 15
      return { topicId: t.id, topicName: t.name, minutes: mins, reason: t.reason, questionIds: t.questionIds.slice(0, 8) }
    })
    let plan = normalizePlan({ id: uid('plan'), name: ({ balanced: '均衡补洞', gap: '零覆盖优先', recent: '近期信号', mastery: '薄弱优先' }[opts.mode] || '复习') + '蓝本 · ' + dayKey(), createdAt: Date.now(), hours: opts.hours, mode: opts.mode, items: items, done: [] })
    db.plans.unshift(plan)
    return plan
  }

  function parseCSV(text) {
    let rows = [], row = [], cell = '', quote = false
    text = String(text || '').replace(/^\uFEFF/, '')
    for (let i = 0; i < text.length; i++) {
      let c = text[i]
      if (quote) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
        else if (c === '"') quote = false
        else cell += c
      } else if (c === '"') quote = true
      else if (c === ',') { row.push(cell); cell = '' }
      else if (c === '\n') { row.push(cell.replace(/\r$/, '')); if (row.some(function (x) { return flat(x) })) rows.push(row); row = []; cell = '' }
      else cell += c
    }
    row.push(cell.replace(/\r$/, '')); if (row.some(function (x) { return flat(x) })) rows.push(row)
    if (rows.length < 2) throw new Error('CSV 至少需要表头和一行题目')
    let headers = rows[0].map(function (x) { return flat(x) })
    let required = ['stem', 'year', 'subject', 'topicId', 'topicName', 'paper']
    required.forEach(function (k) { if (headers.indexOf(k) < 0) throw new Error('CSV 缺少列：' + k) })
    return rows.slice(1).map(function (r) {
      let o = {}
      headers.forEach(function (h, i) { o[h] = r[i] == null ? '' : r[i] })
      return normalizeQuestion(o)
    }).filter(Boolean)
  }

  function csvCell(v) { let s = String(v == null ? '' : v); return '"' + s.replace(/"/g, '""') + '"' }
  function exportCSV(db) {
    let fields = ['id', 'stem', 'answer', 'solution', 'year', 'subject', 'topicId', 'topicName', 'chapter', 'paper', 'type', 'difficulty', 'score', 'status', 'mastery', 'attempts', 'correct', 'source', 'sourceUrl', 'notes']
    let lines = [fields.map(csvCell).join(',')]
    db.questions.forEach(function (q) { lines.push(fields.map(function (f) { return csvCell(q[f]) }).join(',')) })
    return '﻿' + lines.join('\r\n')
  }

  function archiveJSON(ctx) { return JSON.stringify({ format: 'yali-past-paper-radar', schema: 1, version: VERSION, exportedAt: new Date().toISOString(), data: dbGet(ctx) }, null, 2) }

  function restoreJSON(ctx, text, mode) {
    let payload = JSON.parse(text), raw = payload && payload.data ? payload.data : payload
    if (!raw || !Array.isArray(raw.questions)) throw new Error('不是有效的真题情报局备份')
    let incoming = raw.questions.map(normalizeQuestion).filter(Boolean)
    let db = dbGet(ctx)
    try { keep(ctx, UNDO_KEY, JSON.stringify(db)) } catch (e) { }
    if (mode === 'replace') {
      db = { schema: 1, questions: incoming, plans: safeArray(raw.plans).map(normalizePlan).filter(Boolean), sources: safeArray(raw.sources), customTopics: safeArray(raw.customTopics), settings: Object.assign(blankDb().settings, raw.settings || {}), updatedAt: Date.now() }
    } else {
      let seen = {}
      db.questions.forEach(function (q) { seen[q.fingerprint] = true; if (q.sourceId) seen['id:' + q.sourceId] = true })
      incoming.forEach(function (q) { if (!seen[q.fingerprint] && !(q.sourceId && seen['id:' + q.sourceId])) { db.questions.push(q); seen[q.fingerprint] = true } })
      let plans = {}; db.plans.forEach(function (p) { plans[p.id] = true })
      safeArray(raw.plans).map(normalizePlan).filter(Boolean).forEach(function (p) { if (!plans[p.id]) db.plans.push(p) })
    }
    dbSave(ctx, db)
    return db
  }

  function blueprintMarkdown(plan, db, subject) {
    let lines = ['# ' + plan.name, '', '> 生成：' + new Date(plan.createdAt).toLocaleString() + '｜总预算 ' + plan.hours + ' 小时', '',
      '> 排名仅描述当前样本覆盖与自报掌握度，不构成命题预测。', '']
    plan.items.forEach(function (x, i) {
      lines.push('## ' + (i + 1) + '. ' + x.topicName + '｜' + x.minutes + ' 分钟', '', '- 排名依据：' + x.reason, '- 建议动作：先独立回忆框架，再从样本抽题；结束后记录新题正确率与最早卡点。')
      let qs = x.questionIds.map(function (id) { return db.questions.find(function (q) { return q.id === id }) }).filter(Boolean).slice(0, 4)
      if (qs.length) { lines.push('- 样本：'); qs.forEach(function (q) { lines.push('  - ' + (q.year || '年份待补') + '《' + q.paper + '》：' + clip(q.stem, 110)) }) }
      lines.push('')
    })
    return lines.join('\n')
  }

  function classifyAI(ctx, q) {
    let idx = topicIndex(dbGet(ctx), q.subject), topics = Object.keys(idx).map(function (k) { return { id: k, name: idx[k].name, chapter: idx[k].chapter } })
    if (!topics.length) return Promise.resolve(null)
    if (!ctx.ai.has()) return Promise.resolve(null)
    let sys = '你是真题考点标注员。只能返回 JSON {"topicId":"候选id或空","chapter":"章节","confidence":0-100,"reason":"不超过80字"}。只能使用候选 id；无法确定就留空，不能凭题面编造年份或来源。'
    return ctx.ai.json(sys, JSON.stringify({ stem: q.stem.slice(0, 4500), topics: topics }), { ctx: AI_CTX }).then(function (r) {
      if (!r || !idx[r.topicId]) return null
      return { topicId: r.topicId, topicName: idx[r.topicId].name, chapter: r.chapter || idx[r.topicId].chapter, confidence: int(r.confidence, 0, 100, 50), reason: clip(r.reason, 100) }
    }).catch(function () { return null })
  }

  function css() {
    return `
.pr-root{--pr-ink:#315e72;--pr-cyan:#2b8794;--pr-gold:#cf9e4b;--pr-soft:color-mix(in srgb,var(--pr-cyan) 9%,var(--card));max-width:1280px;margin:auto;padding-bottom:28px;color:var(--text)}
.pr-root *{box-sizing:border-box}.pr-root button,.pr-root input,.pr-root select,.pr-root textarea{font:inherit}
.pr-shell{background:var(--card);border:1px solid var(--line);border-radius:22px;overflow:hidden;box-shadow:0 20px 55px rgba(25,57,68,.07)}
.pr-hero{padding:23px 25px;background:linear-gradient(120deg,color-mix(in srgb,var(--pr-cyan) 15%,var(--card)),var(--card) 66%);border-bottom:1px solid var(--line);position:relative;overflow:hidden}
.pr-hero:after{content:'';position:absolute;width:280px;height:280px;right:-60px;top:-155px;border-radius:50%;background:repeating-radial-gradient(circle,transparent 0 28px,color-mix(in srgb,var(--pr-cyan) 14%,transparent) 29px 30px)}
.pr-kicker{color:var(--pr-cyan);font-size:10px;font-weight:850;letter-spacing:.17em}.pr-title{font-size:26px;font-weight:880;letter-spacing:-.035em;margin:5px 0}.pr-sub{font-size:12px;line-height:1.7;color:var(--muted);max-width:750px;margin:0}
.pr-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:15px;position:relative;z-index:1}
.pr-nav{display:flex;padding:9px 13px;gap:4px;border-bottom:1px solid var(--line);overflow:auto}.pr-nav button{border:0;background:transparent;color:var(--muted);padding:9px 14px;border-radius:9px;font-size:12px;font-weight:650;white-space:nowrap;cursor:pointer}.pr-nav button.on{color:white;background:var(--pr-ink)}
.pr-body{padding:20px 22px}.pr-grid{display:grid;gap:14px}.pr-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}.pr-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}.pr-cols-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.pr-card{border:1px solid var(--line);border-radius:15px;background:var(--card);padding:15px;min-width:0}.pr-card.soft{background:var(--pr-soft)}
.pr-card-h{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;font-size:13px;font-weight:780}.pr-card-h small{font-weight:500;color:var(--muted)}
.pr-stat{border-top:3px solid var(--pr-cyan)}.pr-stat.gold{border-color:var(--pr-gold)}.pr-num{font-size:29px;font-weight:850;letter-spacing:-.04em;font-variant-numeric:tabular-nums}.pr-label{font-size:11px;color:var(--muted);margin-top:6px}.pr-note{font-size:10px;color:var(--muted);line-height:1.65;margin-top:5px}
.pr-btn{border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--text);padding:7px 11px;font-size:11px;font-weight:650;cursor:pointer;transition:all .16s}.pr-btn:hover{border-color:var(--pr-cyan);transform:translateY(-1px)}.pr-btn.primary{background:var(--pr-ink);border-color:var(--pr-ink);color:white}.pr-btn.gold{background:var(--pr-gold);border-color:var(--pr-gold);color:#172a30}.pr-btn.small{padding:5px 8px;font-size:10px}.pr-btn.danger{color:var(--danger,#c34c4c)}.pr-btn:disabled{opacity:.4;cursor:not-allowed}
.pr-input,.pr-select,.pr-textarea{width:100%;border:1px solid var(--line);border-radius:9px;background:var(--bg);color:var(--text);padding:9px 10px;font-size:12px;outline:none}.pr-input:focus,.pr-select:focus,.pr-textarea:focus{border-color:var(--pr-cyan);box-shadow:0 0 0 3px color-mix(in srgb,var(--pr-cyan) 10%,transparent)}.pr-textarea{min-height:90px;line-height:1.6;resize:vertical}
.pr-field{display:grid;gap:6px;margin-bottom:11px}.pr-field label{font-size:11px;font-weight:700;color:var(--muted)}.pr-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px}.pr-form-grid.thirds{grid-template-columns:repeat(3,minmax(0,1fr))}
.pr-tag{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:999px;padding:3px 7px;font-size:10px;color:var(--muted);background:var(--card)}.pr-tag.hot{border-color:color-mix(in srgb,var(--pr-gold) 45%,var(--line));color:#a77424;background:color-mix(in srgb,var(--pr-gold) 8%,var(--card))}
.pr-filter{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:13px}.pr-filter .pr-input{max-width:270px}.pr-filter .pr-select{width:auto;min-width:110px}
.pr-table-wrap{overflow:auto;border:1px solid var(--line);border-radius:12px}.pr-table{width:100%;border-collapse:collapse;font-size:11px;min-width:780px}.pr-table th{position:sticky;top:0;background:var(--bg);color:var(--muted);font-size:10px;text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);z-index:1}.pr-table td{padding:10px;border-bottom:1px solid var(--line);vertical-align:top;line-height:1.6}.pr-table tr:last-child td{border-bottom:0}.pr-table tr:hover td{background:color-mix(in srgb,var(--pr-cyan) 3%,var(--card))}.pr-table .stem{max-width:360px;min-width:240px;cursor:pointer;font-weight:600}.pr-table .number{text-align:right;font-variant-numeric:tabular-nums}
.pr-radar-row{display:grid;grid-template-columns:minmax(130px,1.1fr) minmax(150px,2fr) 65px;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);cursor:pointer}.pr-radar-row:last-child{border:0}.pr-radar-name{font-size:12px;font-weight:700}.pr-radar-meta{font-size:9px;color:var(--muted);margin-top:4px}.pr-track{height:9px;background:var(--line);border-radius:10px;overflow:hidden}.pr-fill{height:100%;background:linear-gradient(90deg,var(--pr-cyan),var(--pr-gold));border-radius:10px}.pr-score{text-align:right;font-weight:800;font-variant-numeric:tabular-nums}
.pr-chart{display:flex;align-items:flex-end;gap:7px;height:175px;padding:15px 5px 0;border-bottom:1px solid var(--line)}.pr-chart-col{flex:1;min-width:22px;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%;position:relative}.pr-chart-bar{width:min(34px,80%);min-height:2px;background:linear-gradient(180deg,var(--pr-cyan),color-mix(in srgb,var(--pr-cyan) 45%,transparent));border-radius:5px 5px 0 0}.pr-chart-value{font-size:9px;margin-bottom:4px}.pr-chart-year{position:absolute;bottom:-22px;font-size:9px;color:var(--muted)}
.pr-edge{display:grid;grid-template-columns:1fr auto 1fr auto;align-items:center;gap:8px;font-size:11px;margin:9px 0}.pr-edge span:last-child{text-align:left}.pr-edge b{color:var(--pr-gold)}
.pr-plan{display:grid;grid-template-columns:44px 1fr auto;gap:12px;padding:13px 0;border-bottom:1px solid var(--line);align-items:start}.pr-plan:last-child{border:0}.pr-plan-index{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;background:var(--pr-soft);color:var(--pr-cyan);font-weight:800}.pr-plan-name{font-size:13px;font-weight:750}.pr-plan-reason{font-size:10px;color:var(--muted);line-height:1.6;margin-top:4px}.pr-minutes{font-weight:800;color:var(--pr-cyan);white-space:nowrap}.pr-plan.done .pr-plan-name{text-decoration:line-through;opacity:.55}
.pr-empty{padding:38px 18px;text-align:center;border:1px dashed var(--line);border-radius:14px;color:var(--muted)}.pr-empty b{display:block;color:var(--text);margin-bottom:6px;font-size:13px}.pr-empty p{font-size:11px;line-height:1.7;max-width:460px;margin:0 auto 14px}
.pr-callout{border:1px solid color-mix(in srgb,var(--pr-cyan) 25%,var(--line));background:var(--pr-soft);padding:12px;border-radius:12px;font-size:11px;line-height:1.75;margin-bottom:13px}.pr-callout.warn{border-color:color-mix(in srgb,var(--pr-gold) 40%,var(--line));background:color-mix(in srgb,var(--pr-gold) 8%,var(--card))}
.pr-split{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(280px,.75fr);gap:14px}.pr-sticky{position:sticky;top:12px;align-self:start}
.pr-question{white-space:pre-wrap;font-size:13px;line-height:1.9;word-break:break-word;max-height:280px;overflow:auto;background:var(--bg);border:1px solid var(--line);padding:13px;border-radius:11px}
.pr-detail-row{display:grid;grid-template-columns:90px 1fr;gap:9px;font-size:11px;line-height:1.7;margin:8px 0}.pr-detail-row>span:first-child{color:var(--muted)}
.pr-formula{font-family:var(--font-mono,monospace);font-size:10px;line-height:1.8;background:var(--bg);padding:11px;border-radius:9px;color:var(--muted)}
.pr-modal{position:fixed;inset:0;z-index:10000;background:rgba(10,24,31,.48);backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;padding:20px}.pr-dialog{width:min(760px,100%);max-height:90vh;overflow:auto;border:1px solid var(--line);border-radius:18px;background:var(--card);padding:20px;box-shadow:0 28px 90px rgba(0,0,0,.26)}.pr-dialog-h{display:flex;justify-content:space-between;align-items:center;margin-bottom:15px;font-size:17px;font-weight:800}.pr-close{border:0;background:transparent;color:var(--muted);font-size:20px;cursor:pointer}.pr-dialog-actions{display:flex;justify-content:flex-end;gap:8px;border-top:1px solid var(--line);padding-top:14px;margin-top:15px}
.pr-foot{display:flex;justify-content:space-between;gap:10px;margin-top:18px;padding-top:13px;border-top:1px solid var(--line);font-size:10px;color:var(--muted)}.pr-hidden{display:none!important}
@media(max-width:900px){.pr-cols-4{grid-template-columns:repeat(2,minmax(0,1fr))}.pr-cols-3{grid-template-columns:repeat(2,minmax(0,1fr))}.pr-split{grid-template-columns:1fr}.pr-sticky{position:static}.pr-form-grid.thirds{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){.pr-shell{border-radius:15px}.pr-hero{padding:19px}.pr-title{font-size:22px}.pr-body{padding:12px}.pr-cols-2,.pr-cols-3,.pr-cols-4,.pr-form-grid,.pr-form-grid.thirds{grid-template-columns:1fr}.pr-filter .pr-input{max-width:none}.pr-filter .pr-select{flex:1}.pr-radar-row{grid-template-columns:minmax(100px,1fr) 1fr 42px;gap:8px}.pr-plan{grid-template-columns:36px 1fr}.pr-minutes{grid-column:2}.pr-modal{padding:8px}.pr-dialog{padding:15px}.pr-foot{flex-direction:column}}
`
  }

  function state(ctx) {
    let s = null
    try { s = keep(ctx, KEEP_KEY) } catch (e) { }
    s = s && typeof s === 'object' ? s : {}
    return {
      view: VIEWS.some(function (v) { return v[0] === s.view }) ? s.view : 'overview',
      subject: SYLLABUS[s.subject] ? s.subject : 'math', query: '', year: '', topic: '', status: '',
      selected: '', selectedPlan: '', modal: '', mode: 'balanced', message: '', classification: null
    }
  }
  function keep(ctx, S) { try { keep(ctx, KEEP_KEY, { view: S.view, subject: S.subject }) } catch (e) { } }
  function btn(label, act, cls, id) { return '<button class="pr-btn ' + (cls || '') + '" data-pr-act="' + act + '"' + (id ? ' data-id="' + esc(id) + '"' : '') + '>' + label + '</button>' }
  function empty(title, text, action) { return '<div class="pr-empty"><b>' + esc(title) + '</b><p>' + esc(text) + '</p>' + (action || '') + '</div>' }
  function subjectName(s) { return ({ math: '数学', english: '英语', politics: '政治', '408': '408', custom: '自定义' })[s] || s }
  function subjectOptions(selected) { return Object.keys(SYLLABUS).map(function (s) { return '<option value="' + s + '"' + (selected === s ? ' selected' : '') + '>' + subjectName(s) + '</option>' }).join('') }
  function topicName(db, subject, id) { let t = topicIndex(db, subject)[id]; return t ? t.name : (id || '未标考点') }

  function statsHTML(a) {
    return '<div class="pr-grid pr-cols-4"><div class="pr-card pr-stat"><div class="pr-num">' + a.questions + '</div><div class="pr-label">有效真题样本</div><div class="pr-note">' + a.papers + ' 份卷 / ' + a.years + ' 个年份</div></div>'
      + '<div class="pr-card pr-stat"><div class="pr-num">' + a.coverageRate + '%</div><div class="pr-label">考点样本覆盖</div><div class="pr-note">' + a.covered + ' 已覆盖 · ' + a.gaps + ' 零覆盖</div></div>'
      + '<div class="pr-card pr-stat gold"><div class="pr-num">' + a.unknownYear + '</div><div class="pr-label">年份待补</div><div class="pr-note">不识别就留空，不参与近期权重</div></div>'
      + '<div class="pr-card pr-stat gold"><div class="pr-num">' + a.verificationRate + '%</div><div class="pr-label">人工复核率</div><div class="pr-note">' + a.insufficient + ' 个考点样本仍不足</div></div></div>'
  }

  function trendHTML(a) {
    if (!a.trend.length) return empty('还没有可比较的年份', '补全样本年份后，这里才画趋势；不会用入库时间冒充考试年份。')
    let max = Math.max.apply(null, a.trend.map(function (x) { return x.count }).concat([1]))
    return '<div class="pr-chart">' + a.trend.map(function (x) { return '<div class="pr-chart-col"><span class="pr-chart-value">' + x.count + '</span><i class="pr-chart-bar" style="height:' + Math.round(x.count * 100 / max) + '%"></i><span class="pr-chart-year">' + x.year + '</span></div>' }).join('') + '</div><div style="height:25px"></div>'
  }

  function radarRows(rows, limit) {
    let max = Math.max.apply(null, rows.map(function (t) { return t.priority }).concat([1]))
    return rows.slice(0, limit || rows.length).map(function (t) {
      return '<div class="pr-radar-row" data-pr-topic="' + esc(t.id) + '"><div><div class="pr-radar-name">' + esc(t.name) + '</div><div class="pr-radar-meta">' + esc(t.chapter) + ' · ' + t.count + ' 道 · 置信 ' + t.sampleConfidence + '%</div></div><div class="pr-track"><div class="pr-fill" style="width:' + Math.round(t.priority * 100 / max) + '%"></div></div><div class="pr-score">' + t.priority + '</div></div>'
    }).join('')
  }

  function overviewHTML(db, S) {
    let a = analytics(db, S.subject), out = [statsHTML(a), '<div class="pr-grid pr-cols-2" style="margin-top:14px"><section class="pr-card"><div class="pr-card-h">年份覆盖 <small>题数，不是难度</small></div>', trendHTML(a), '</section><section class="pr-card"><div class="pr-card-h">优先补位 <small>可点开查看公式</small></div>']
    if (!a.questions) out.push(empty('先建立你的真题样本', '从站内题库和题卷只读导入，或用 CSV 按真实年份录入。', btn('导入站内样本', 'import-store', 'primary')))
    else out.push(radarRows(a.highPriority, 7))
    out.push('</section></div><div class="pr-grid pr-cols-2" style="margin-top:14px"><section class="pr-card"><div class="pr-card-h">同卷共现 <small>只描述样本，不代表因果</small></div>')
    if (!a.edges.length) out.push('<div class="pr-empty">至少需要同卷标注两个考点的样本</div>')
    a.edges.slice(0, 6).forEach(function (e) { out.push('<div class="pr-edge"><span>' + esc(e.aName) + '</span><b>×</b><span>' + esc(e.bName) + '</span><b>' + e.count + ' 卷</b></div>') })
    out.push('</section><section class="pr-card soft"><div class="pr-card-h">读图纪律 <small>防止“数据看起来科学”</small></div><div class="pr-callout"><b>频率不是概率。</b><br>样本来自你的题库与手工录入，不等于全部历年真题。样本覆盖率低时，排名只应用于补资料，不用于断言明年考什么。</div><div class="pr-callout warn"><b>近期权重可解释。</b><br>每道题按 halfLife=' + db.settings.halfLife + ' 年衰减；无年份只给保守权重 0.35。Beta(2,2) 平滑避免“一次做对=100%掌握”。</div></section></div>')
    return out.join('')
  }

  function filteredQuestions(db, S) {
    let q = S.query.toLowerCase()
    return db.questions.filter(function (x) {
      if (x.subject !== S.subject) return false
      if (S.year && String(x.year) !== S.year) return false
      if (S.topic && x.topicId !== S.topic) return false
      if (S.status && x.status !== S.status) return false
      if (q && (x.stem + ' ' + x.paper + ' ' + x.topicName + ' ' + x.source).toLowerCase().indexOf(q) < 0) return false
      return true
    }).sort(function (a, b) { return b.year - a.year || b.updatedAt - a.updatedAt })
  }

  function libraryHTML(db, S) {
    let rows = filteredQuestions(db, S), years = uniq(db.questions.filter(function (x) { return x.subject === S.subject }).map(function (x) { return x.year })).sort(function (a, b) { return b - a })
    let topics = topicsFor(db, S.subject)
    let out = ['<div class="pr-filter"><input class="pr-input" data-pr-filter="query" value="' + esc(S.query) + '" placeholder="搜题干、卷名、考点、来源"><select class="pr-select" data-pr-filter="year"><option value="">全部年份</option>', years.map(function (y) { return '<option value="' + y + '"' + (S.year === String(y) ? ' selected' : '') + '>' + (y || '待补') + '</option>' }).join(''), '</select><select class="pr-select" data-pr-filter="topic"><option value="">全部考点</option>', topics.map(function (t) { return '<option value="' + esc(t.id) + '"' + (S.topic === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>' }).join(''), '</select><select class="pr-select" data-pr-filter="status"><option value="">全部状态</option>', Object.keys(STATUS).map(function (k) { return '<option value="' + k + '"' + (S.status === k ? ' selected' : '') + '>' + STATUS[k] + '</option>' }).join(''), '</select>', btn('清除', 'clear-filter', 'small'), '<span class="pr-tag">' + rows.length + ' 道</span></div>']
    if (!rows.length) out.push(empty('没有匹配样本', db.questions.length ? '调整科目或清除筛选。' : '先导入站内样本，或手动添加第一道真题。', btn('手动添加', 'new-question', 'primary')))
    else {
      out.push('<div class="pr-table-wrap"><table class="pr-table"><thead><tr><th>题目</th><th>年份 / 试卷</th><th>考点</th><th>题型</th><th>状态</th><th>操作</th></tr></thead><tbody>')
      rows.slice(0, 250).forEach(function (q) {
        out.push('<tr><td class="stem" data-pr-select="' + esc(q.id) + '">' + esc(clip(q.stem, 130)) + '</td><td>' + (q.year || '待补') + '<br><small>' + esc(clip(q.paper, 45)) + '</small></td><td>' + esc(q.topicName) + '<br><small>' + esc(q.chapter) + '</small></td><td>' + esc(q.type) + '<br><small>难度 ' + q.difficulty + '</small></td><td><span class="pr-tag">' + STATUS[q.status] + '</span></td><td>' + btn('详情', 'detail', 'small', q.id) + '</td></tr>')
      })
      out.push('</tbody></table></div>' + (rows.length > 250 ? '<p class="pr-note">为保持列表流畅，仅显示前 250 条；导出包含全部 ' + rows.length + ' 条筛选前样本。</p>' : ''))
    }
    return out.join('')
  }

  function detailHTML(db, S) {
    let q = db.questions.find(function (x) { return x.id === S.selected })
    if (!q) return '<section class="pr-card pr-sticky">' + empty('选择一道真题', '查看完整题干、来源、掌握度与标注。') + '</section>'
    let r = radar(db, q.subject).find(function (t) { return t.id === q.topicId })
    let out = ['<section class="pr-card pr-sticky"><div class="pr-card-h">样本详情 <small>' + esc(q.id.slice(-10)) + '</small></div><div class="pr-question">' + esc(q.stem) + '</div>',
      '<div class="pr-detail-row"><span>来源</span><b>' + esc(q.paper) + ' · ' + (q.year || '年份待补') + '</b></div>',
      '<div class="pr-detail-row"><span>考点</span><b>' + esc(q.topicName) + ' / ' + esc(q.chapter) + '</b></div>',
      '<div class="pr-detail-row"><span>复核状态</span><b>' + STATUS[q.status] + '</b></div>',
      '<div class="pr-detail-row"><span>掌握估计</span><b>' + (r && r.mastery != null ? r.mastery + '%（含同考点平滑）' : '尚无作答样本') + '</b></div>',
      '<div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:12px">' + btn('编辑标注', 'edit-question', 'primary', q.id) + btn('AI 辅助标注', 'classify', '', q.id) + btn(q.status === 'verified' ? '取消复核' : '标为已复核', 'verify-question', 'small', q.id) + btn(q.status === 'excluded' ? '恢复计入' : '排除样本', 'exclude-question', 'small', q.id) + btn('删除', 'delete-question', 'small danger', q.id) + '</div>']
    if (S.classification && S.classification.id === q.id) out.push('<div class="pr-callout" style="margin-top:12px"><b>AI 建议（未自动写入）</b><br>' + esc(S.classification.text) + '</div>')
    if (q.answer) out.push('<div class="pr-detail-row"><span>答案</span><div>' + esc(q.answer) + '</div></div>')
    if (q.solution) out.push('<div class="pr-detail-row"><span>解析</span><div class="pr-question" style="max-height:160px">' + esc(q.solution) + '</div></div>')
    out.push('</section>')
    return out.join('')
  }

  function radarHTML(db, S) {
    let rows = radar(db, S.subject, { mode: S.mode }), a = analytics(db, S.subject)
    let out = ['<div class="pr-filter"><span class="pr-tag">排序目标</span>', ['balanced', 'gap', 'recent', 'mastery'].map(function (m) { return '<button class="pr-btn ' + (S.mode === m ? 'primary' : '') + '" data-pr-mode="' + m + '">' + ({ balanced: '均衡', gap: '零覆盖', recent: '近期信号', mastery: '薄弱' })[m] + '</button>' }).join(''), '<span class="pr-tag">半衰期 ' + db.settings.halfLife + ' 年</span></div>',
      '<div class="pr-callout"><b>当前口径：</b>优先级 = 大纲自评权重 + 衰减频率 + 零覆盖 + 掌握缺口 + 跨年持续度。换排序目标会改变权重，但底层样本不变。</div>',
      '<section class="pr-card"><div class="pr-card-h">' + subjectName(S.subject) + '考点雷达 <small>' + rows.length + ' 个考点</small></div>', rows.length ? radarRows(rows) : empty('这个科目还没有考点', '可在“来源与备份”添加自定义考点，或先导入带标注的样本。'), '</section>',
      '<div class="pr-grid pr-cols-2" style="margin-top:14px"><section class="pr-card"><div class="pr-card-h">样本与公式 <small>每一项都可复算</small></div><div class="pr-formula">recency = 0.5 ^ ((基准年 - 考试年) / 半衰期)\nweighted = Σ recency × 题目分值\nmastery = (答对次数 + 2) / (作答次数 + 4)\ncoverage = 当前科目有样本考点 / 当前考点全集</div></section>',
      '<section class="pr-card"><div class="pr-card-h">需要谨慎解读 <small>' + a.insufficient + ' 个低样本点</small></div>']
    rows.filter(function (t) { return t.insufficient }).slice(0, 5).forEach(function (t) { out.push('<div class="pr-callout warn"><b>' + esc(t.name) + '</b><br>' + esc(t.reason) + '。当前样本置信度 ' + t.sampleConfidence + '%，优先补资料而非下结论。</div>') })
    out.push('</section></div>')
    return out.join('')
  }

  function blueprintHTML(db, S) {
    let plan = db.plans.find(function (p) { return p.id === S.selectedPlan }) || db.plans[0], out = ['<div class="pr-card soft"><div class="pr-card-h">生成下一轮复习蓝本 <small>预算按优先级分配，保留理由</small></div><div class="pr-form-grid thirds"><div class="pr-field"><label>总小时数</label><input class="pr-input" type="number" min="1" max="500" data-plan-field="hours" value="' + db.settings.targetHours + '"></div><div class="pr-field"><label>策略</label><select class="pr-select" data-plan-field="mode"><option value="balanced">均衡补洞</option><option value="gap">零覆盖优先</option><option value="recent">近期信号</option><option value="mastery">薄弱优先</option></select></div><div class="pr-field"><label>考点数量</label><input class="pr-input" type="number" min="1" max="30" data-plan-field="count" value="8"></div></div>' + btn('生成并保存蓝本', 'make-plan', 'primary') + '</div>']
    if (!plan) return out.join('') + '<div style="margin-top:14px">' + empty('还没有蓝本', '选择预算与策略后生成；每项都能追溯到考点样本。') + '</div>'
    out.push('<section class="pr-card" style="margin-top:14px"><div class="pr-card-h"><span>' + esc(plan.name) + '</span><span><select class="pr-select" style="width:auto" data-pr-plan-select>' + db.plans.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === plan.id ? ' selected' : '') + '>' + esc(p.name) + '</option>' }).join('') + '</select></span></div>')
    plan.items.forEach(function (x, i) {
      let key = plan.id + ':' + x.topicId, done = plan.done.indexOf(key) >= 0
      out.push('<div class="pr-plan' + (done ? ' done' : '') + '"><div class="pr-plan-index">' + (i + 1) + '</div><div><div class="pr-plan-name">' + esc(x.topicName) + '</div><div class="pr-plan-reason">' + esc(x.reason) + '</div><div style="margin-top:7px">' + btn(done ? '标为未完成' : '完成此项', 'toggle-plan-item', 'small', key) + ' ' + btn('查看样本', 'plan-topic', 'small', x.topicId) + '</div></div><div class="pr-minutes">' + x.minutes + ' 分钟</div></div>')
    })
    out.push('<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' + btn('导出蓝本 Markdown', 'export-plan', 'primary', plan.id) + btn('删除蓝本', 'delete-plan', 'danger', plan.id) + '</div></section>')
    return out.join('')
  }

  function dataHTML(db) {
    let out = ['<div class="pr-grid pr-cols-2"><section class="pr-card"><div class="pr-card-h">样本与蓝本备份 <small>完整 JSON 可恢复</small></div><p class="pr-note">CSV 适合批量维护题目；JSON 同时包含蓝本、自定义考点、设置与来源账本。合并导入按来源 id 与内容指纹去重。</p><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:13px">' + btn('导入站内题库/题卷', 'import-store', 'primary') + btn('录入 CSV', 'import-csv') + btn('导出 CSV', 'export-csv') + btn('导出完整 JSON', 'export-json') + btn('合并 JSON', 'restore-json') + btn('整档恢复', 'replace-json', 'danger') + btn('撤销删除/覆盖', 'undo') + '</div><input class="pr-hidden" type="file" data-pr-file accept=".json,.csv,text/csv,application/json"></section>',
      '<section class="pr-card"><div class="pr-card-h">分析设置 <small>只影响后续计算</small></div><div class="pr-form-grid"><div class="pr-field"><label>近期衰减半衰期（年）</label><input class="pr-input" type="number" min="1" max="20" data-setting="halfLife" value="' + db.settings.halfLife + '"></div><div class="pr-field"><label>近期基准年</label><input class="pr-input" type="number" min="1980" max="2100" data-setting="recentYear" value="' + db.settings.recentYear + '"></div><div class="pr-field"><label>默认复习小时</label><input class="pr-input" type="number" min="0.25" max="500" step="0.25" data-setting="targetHours" value="' + db.settings.targetHours + '"></div><div class="pr-field"><label>低样本阈值（道）</label><input class="pr-input" type="number" min="1" max="50" data-setting="minSamples" value="' + db.settings.minSamples + '"></div></div>' + btn('保存分析设置', 'save-settings', 'primary') + '</section></div>',
      '<section class="pr-card" style="margin-top:14px"><div class="pr-card-h">自定义考点 <small>用于自定义科目或补齐大纲</small></div><div class="pr-form-grid thirds"><div class="pr-field"><input class="pr-input" data-topic-field="name" placeholder="考点名称"></div><div class="pr-field"><input class="pr-input" data-topic-field="chapter" placeholder="所属章节"></div><div class="pr-field"><input class="pr-input" type="number" min="1" max="10" data-topic-field="weight" value="5" placeholder="权重 1–10"></div></div>' + btn('添加考点', 'add-topic') + '<div style="margin-top:12px">' + db.customTopics.map(function (t) { return '<span class="pr-tag" style="margin:3px">' + esc(t.chapter) + ' / ' + esc(t.name) + ' · ' + t.weight + '</span>' }).join('') + '</div></section>',
      '<section class="pr-card" style="margin-top:14px"><div class="pr-card-h">来源账本 <small>' + db.sources.length + ' 次导入</small></div><div class="pr-table-wrap"><table class="pr-table"><thead><tr><th>时间</th><th>来源</th><th>方式</th><th>新增</th><th>说明</th></tr></thead><tbody>']
    db.sources.forEach(function (s) { out.push('<tr><td>' + new Date(s.at).toLocaleString() + '</td><td>' + esc(s.name) + '</td><td>' + esc(s.kind) + '</td><td>' + s.count + '</td><td>' + esc(s.note) + '</td></tr>') })
    out.push('</tbody></table></div></section>')
    return out.join('')
  }

  function questionModal(db, S) {
    let q = db.questions.find(function (x) { return x.id === S.selected }) || { subject: S.subject, year: '', difficulty: 3, score: 2, status: 'unreviewed', type: '单选' }
    let topics = topicsFor(db, q.subject)
    return '<div class="pr-modal"><section class="pr-dialog" role="dialog" aria-modal="true"><div class="pr-dialog-h"><span>' + (q.id ? '编辑真题样本' : '手动添加真题') + '</span><button class="pr-close" data-pr-act="close-modal">×</button></div>'
      + '<div class="pr-field"><label>题干 *</label><textarea class="pr-textarea" rows="5" data-f="stem">' + esc(q.stem || '') + '</textarea></div>'
      + '<div class="pr-form-grid thirds"><div class="pr-field"><label>科目</label><select class="pr-select" data-f="subject">' + subjectOptions(q.subject) + '</select></div><div class="pr-field"><label>考试年份（未知留空）</label><input class="pr-input" type="number" min="1980" max="2100" data-f="year" value="' + (q.year || '') + '"></div><div class="pr-field"><label>题型</label><select class="pr-select" data-f="type">' + QUESTION_TYPES.map(function (t) { return '<option' + (q.type === t ? ' selected' : '') + '>' + t + '</option>' }).join('') + '</select></div></div>'
      + '<div class="pr-field"><label>试卷名称 *</label><input class="pr-input" data-f="paper" value="' + esc(q.paper || '') + '" placeholder="如：2024 年全国硕士研究生入学考试数学一"></div>'
      + '<div class="pr-form-grid"><div class="pr-field"><label>考点</label><select class="pr-select" data-f="topicId"><option value="">未标考点</option>' + topics.map(function (t) { return '<option value="' + esc(t.id) + '"' + (q.topicId === t.id ? ' selected' : '') + '>' + esc(t.chapter + ' / ' + t.name) + '</option>' }).join('') + '</select></div><div class="pr-field"><label>来源说明</label><input class="pr-input" data-f="source" value="' + esc(q.source || '手动录入') + '"></div></div>'
      + '<div class="pr-form-grid thirds"><div class="pr-field"><label>难度 1–5</label><input class="pr-input" type="number" min="1" max="5" data-f="difficulty" value="' + q.difficulty + '"></div><div class="pr-field"><label>分值</label><input class="pr-input" type="number" min="0" max="100" data-f="score" value="' + q.score + '"></div><div class="pr-field"><label>自评掌握度（可空）</label><input class="pr-input" type="number" min="0" max="100" data-f="mastery" value="' + (q.mastery == null ? '' : q.mastery) + '"></div></div>'
      + '<div class="pr-form-grid"><div class="pr-field"><label>作答次数</label><input class="pr-input" type="number" min="0" max="999" data-f="attempts" value="' + q.attempts + '"></div><div class="pr-field"><label>答对次数</label><input class="pr-input" type="number" min="0" max="999" data-f="correct" value="' + q.correct + '"></div></div>'
      + '<div class="pr-field"><label>答案</label><textarea class="pr-textarea" data-f="answer">' + esc(q.answer || '') + '</textarea></div><div class="pr-field"><label>解析 / 复核备注</label><textarea class="pr-textarea" data-f="solution">' + esc(q.solution || '') + '</textarea></div>'
      + '<div class="pr-dialog-actions">' + btn('取消', 'close-modal') + btn('保存样本', 'save-question', 'primary') + '</div></section></div>'
  }

  function render(root, ctx, S) {
    let db = dbGet(ctx), content = ''
    if (S.view === 'overview') content = overviewHTML(db, S)
    else if (S.view === 'library') content = '<div class="pr-split"><div>' + libraryHTML(db, S) + '</div>' + detailHTML(db, S) + '</div>'
    else if (S.view === 'radar') content = radarHTML(db, S)
    else if (S.view === 'blueprint') content = blueprintHTML(db, S)
    else content = dataHTML(db)
    root.innerHTML = '<div class="pr-root"><div class="pr-shell"><header class="pr-hero"><div class="pr-kicker">PAST PAPER INTELLIGENCE · EVIDENCE, NOT PROPHECY</div><h1 class="pr-title">真题情报局</h1><p class="pr-sub">把散落的真题整理成带来源的样本，检查考点覆盖、年份持续度和掌握缺口，再生成一份每一项都能解释原因的复习蓝本。</p><div class="pr-actions">' + btn('导入站内样本', 'import-store', 'primary') + btn('手动添加真题', 'new-question') + btn('生成复习蓝本', 'go-blueprint', 'gold') + '<select class="pr-select" style="width:auto" data-pr-subject>' + subjectOptions(S.subject) + '</select></div></header><nav class="pr-nav">' + VIEWS.map(function (v) { return '<button data-pr-view="' + v[0] + '" class="' + (S.view === v[0] ? 'on' : '') + '">' + v[1] + '</button>' }).join('') + '</nav><main class="pr-body">' + content + '<footer class="pr-foot"><span>v' + VERSION + ' · 样本不预测命题，只指导补洞</span><span>真题事实来自用户与站内数据 · 所有年份可复核</span></footer></main></div></div>' + (S.modal === 'question' ? questionModal(db, S) : '') + (S.message ? '<div class="pr-callout" style="position:fixed;right:20px;bottom:20px;z-index:10001;background:var(--text);color:var(--card)">' + esc(S.message) + '</div>' : '')
  }

  function formData(root) { let o = {}; root.querySelectorAll('[data-f]').forEach(function (el) { o[el.getAttribute('data-f')] = el.value }); return o }

  function saveQuestion(ctx, root, S) {
    let f = formData(root), db = dbGet(ctx)
    if (!flat(f.stem)) throw new Error('题干不能为空')
    if (!flat(f.paper)) throw new Error('请填写真实试卷名称')
    let old = db.questions.find(function (q) { return q.id === S.selected })
    let t = topicIndex(db, f.subject)[f.topicId]
    let q = normalizeQuestion(Object.assign({}, old || {}, f, {
      id: old ? old.id : uid('q'), topicName: t ? t.name : (old && !f.topicId ? '未标考点' : old ? old.topicName : '未标考点'),
      chapter: t ? t.chapter : old ? old.chapter : '未分章', mastery: f.mastery === '' ? null : f.mastery,
      updatedAt: Date.now(), createdAt: old ? old.createdAt : Date.now(), status: old ? old.status : 'unreviewed'
    }))
    if (q.correct > q.attempts) throw new Error('答对次数不能大于作答次数')
    if (old) Object.assign(old, q); else db.questions.unshift(q)
    S.selected = q.id; S.modal = ''; dbSave(ctx, db)
    return q
  }

  function mount(el, ctx) {
    let S = state(ctx), destroyed = false, timer = 0
    ctx.css.add(css(), NS + 'skin')
    function draw() { if (!destroyed) render(el, ctx, S) }
    function flash(text) { S.message = text; draw(); clearTimeout(timer); timer = setTimeout(function () { S.message = ''; draw() }, 2500) }
    function goto(view) { S.view = view; keep(ctx, S); draw() }
    function importNow() { let r = importStore(ctx); flash('新增 ' + r.added + ' 道，去重 ' + r.skipped + ' 道，年份待补 ' + r.unknownYear + ' 道') }
    function onClick(ev) {
      let v = ev.target.closest && ev.target.closest('[data-pr-view]')
      if (v) { goto(v.getAttribute('data-pr-view')); return }
      let m = ev.target.closest && ev.target.closest('[data-pr-mode]')
      if (m) { S.mode = m.getAttribute('data-pr-mode'); draw(); return }
      let sel = ev.target.closest && ev.target.closest('[data-pr-select]')
      if (sel) { S.selected = sel.getAttribute('data-pr-select'); S.classification = null; draw(); return }
      let rt = ev.target.closest && ev.target.closest('[data-pr-topic]')
      if (rt) { S.topic = rt.getAttribute('data-pr-topic'); S.view = 'library'; draw(); return }
      let b = ev.target.closest && ev.target.closest('[data-pr-act]')
      if (!b) return
      let act = b.getAttribute('data-pr-act'), id = b.getAttribute('data-id'), db
      try {
        if (act === 'import-store') importNow()
        else if (act === 'new-question') { S.selected = ''; S.modal = 'question'; draw() }
        else if (act === 'detail') { S.selected = id; S.view = 'library'; draw() }
        else if (act === 'edit-question') { S.selected = id; S.modal = 'question'; draw() }
        else if (act === 'close-modal') { S.modal = ''; draw() }
        else if (act === 'save-question') { saveQuestion(ctx, el, S); draw() }
        else if (act === 'clear-filter') { S.query = ''; S.year = ''; S.topic = ''; S.status = ''; draw() }
        else if (act === 'verify-question') { db = dbGet(ctx); let q = db.questions.find(function (x) { return x.id === id }); if (q) { q.status = q.status === 'verified' ? 'unreviewed' : 'verified'; q.updatedAt = Date.now(); dbSave(ctx, db); draw() } }
        else if (act === 'exclude-question') { db = dbGet(ctx); let q = db.questions.find(function (x) { return x.id === id }); if (q) { q.status = q.status === 'excluded' ? 'unreviewed' : 'excluded'; q.updatedAt = Date.now(); dbSave(ctx, db); draw() } }
        else if (act === 'delete-question') {
          ctx.api.confirm('删除这道样本？', '只删除插件里的分析样本，不删除站内题库或题卷。可在数据页撤销一次。', function () { db = dbGet(ctx); keep(ctx, UNDO_KEY, JSON.stringify(db)); db.questions = db.questions.filter(function (q) { return q.id !== id }); dbSave(ctx, db); S.selected = ''; flash('样本已删除，可撤销一次') })
        }
        else if (act === 'classify') {
          db = dbGet(ctx); let q = db.questions.find(function (x) { return x.id === id }); if (!q) return
          if (!ctx.ai.has()) { flash('未配置 AI；可在编辑标注中手动选择考点'); return }
          flash('AI 正在给出候选标注…')
          classifyAI(ctx, q).then(function (r) { if (destroyed) return; S.classification = { id: id, text: r ? r.topicName + ' · 置信 ' + r.confidence + '% · ' + r.reason + '。请到编辑标注中确认。' : 'AI 未给出可靠候选，请手动标注。' }; draw() })
        }
        else if (act === 'go-blueprint') goto('blueprint')
        else if (act === 'make-plan') {
          let opts = {}; el.querySelectorAll('[data-plan-field]').forEach(function (x) { opts[x.getAttribute('data-plan-field')] = x.value })
          db = dbGet(ctx); db.settings.targetHours = clamp(opts.hours, 1, 500, 20); let p = makeBlueprint(db, S.subject, opts); dbSave(ctx, db); S.selectedPlan = p.id; flash('蓝本已生成：' + p.items.length + ' 个考点')
        }
        else if (act === 'toggle-plan-item') {
          db = dbGet(ctx); let parts = id.split(':'), p = db.plans.find(function (x) { return x.id === parts[0] }); if (!p) return
          let at = p.done.indexOf(id); if (at >= 0) p.done.splice(at, 1); else p.done.push(id); dbSave(ctx, db); draw()
        }
        else if (act === 'plan-topic') { S.topic = id; goto('library') }
        else if (act === 'export-plan') { db = dbGet(ctx); let p = db.plans.find(function (x) { return x.id === id }); if (p) ctx.api.download(p.name + '.md', blueprintMarkdown(p, db, S.subject), 'text/markdown;charset=utf-8') }
        else if (act === 'delete-plan') { db = dbGet(ctx); db.plans = db.plans.filter(function (p) { return p.id !== id }); dbSave(ctx, db); S.selectedPlan = ''; draw() }
        else if (act === 'export-csv') { ctx.api.download('真题样本_' + dayKey() + '.csv', exportCSV(dbGet(ctx)), 'text/csv;charset=utf-8'); flash('CSV 已导出') }
        else if (act === 'export-json') { ctx.api.download('真题情报局_' + dayKey() + '.json', archiveJSON(ctx)); flash('完整备份已导出') }
        else if (act === 'import-csv' || act === 'restore-json' || act === 'replace-json') { let f = el.querySelector('[data-pr-file]'); f.setAttribute('data-mode', act); f.setAttribute('accept', act === 'import-csv' ? '.csv,text/csv' : '.json,application/json'); f.click() }
        else if (act === 'undo') { let raw = keep(ctx, UNDO_KEY); if (!raw) throw new Error('没有可撤销的删除或覆盖'); ctx.data(DB_KEY, JSON.parse(raw)); keep(ctx, UNDO_KEY, null); flash('已恢复上一快照') }
        else if (act === 'save-settings') {
          db = dbGet(ctx); el.querySelectorAll('[data-setting]').forEach(function (x) { db.settings[x.getAttribute('data-setting')] = num(x.value, db.settings[x.getAttribute('data-setting')]) }); dbSave(ctx, db); flash('分析设置已保存')
        }
        else if (act === 'add-topic') {
          let f = {}; el.querySelectorAll('[data-topic-field]').forEach(function (x) { f[x.getAttribute('data-topic-field')] = x.value })
          if (!flat(f.name)) throw new Error('请填写考点名称')
          db = dbGet(ctx); db.customTopics.push({ id: 'custom-' + hash(f.chapter + '|' + f.name), name: clip(f.name, 120), chapter: clip(f.chapter || '自定义', 100), weight: int(f.weight, 1, 10, 5), subject: 'custom' }); dbSave(ctx, db); flash('自定义考点已添加')
        }
      } catch (e) { flash((e && e.message) || String(e)) }
    }
    function onInput(ev) {
      let f = ev.target && ev.target.getAttribute('data-pr-filter')
      if (!f) return
      S[f] = ev.target.value
      if (ev.target.tagName === 'INPUT') { let pos = ev.target.selectionStart; draw(); let n = el.querySelector('[data-pr-filter="' + f + '"]'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos) } catch (e) { } } } else draw()
    }
    function onChange(ev) {
      if (ev.target.matches('[data-pr-subject]')) { S.subject = ev.target.value; S.topic = ''; S.selected = ''; keep(ctx, S); draw(); return }
      if (ev.target.matches('[data-pr-plan-select]')) { S.selectedPlan = ev.target.value; draw(); return }
      if (ev.target.matches('[data-pr-filter]')) { onInput(ev); return }
      if (ev.target.matches('[data-pr-file]')) {
        let file = ev.target.files && ev.target.files[0], mode = ev.target.getAttribute('data-mode'); if (!file) return
        let reader = new FileReader()
        reader.onload = function () {
          try {
            if (mode === 'import-csv') {
              let rows = parseCSV(String(reader.result)), db = dbGet(ctx), seen = {}, added = 0
              db.questions.forEach(function (q) { seen[q.fingerprint] = true }); rows.forEach(function (q) { if (!seen[q.fingerprint]) { db.questions.push(q); seen[q.fingerprint] = true; added++ } })
              db.sources.unshift({ id: uid('src'), name: file.name, kind: 'CSV', at: Date.now(), count: added, note: '读取 ' + rows.length + ' 行' }); dbSave(ctx, db); flash('CSV 新增 ' + added + ' 道')
            } else {
              let run = function () { restoreJSON(ctx, String(reader.result), mode === 'replace-json' ? 'replace' : 'merge'); flash(mode === 'replace-json' ? '整档恢复完成' : 'JSON 合并完成') }
              if (mode === 'replace-json') ctx.api.confirm('整档恢复？', '当前分析库会被替换，并保留一次撤销快照。', run); else run()
            }
          } catch (e) { flash('导入失败：' + ((e && e.message) || e)) }
          ev.target.value = ''
        }
        reader.readAsText(file)
      }
    }
    function onKey(ev) {
      if (ev.key === 'Escape' && S.modal) { S.modal = ''; draw() }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && S.modal) { ev.preventDefault(); let b = el.querySelector('[data-pr-act="save-question"]'); if (b) b.click() }
    }
    el.addEventListener('click', onClick); el.addEventListener('input', onInput); el.addEventListener('change', onChange); el.addEventListener('keydown', onKey)
    draw()
    return function () {
      destroyed = true; clearTimeout(timer)
      el.removeEventListener('click', onClick); el.removeEventListener('input', onInput); el.removeEventListener('change', onChange); el.removeEventListener('keydown', onKey)
      try { ctx.css.remove(NS + 'skin') } catch (e) { }
      el.innerHTML = ''
    }
  }

  let api = {
    id: PID, name: '真题情报局', version: VERSION, author: '鸦荔扩展',
    desc: '真题样本库 + 可解释考点雷达：年份衰减、零覆盖、Beta 平滑掌握度、同卷共现与复习蓝本；CSV/JSON 回环，AI 仅辅助标注，不做押题预言。',
    init: function (ctx) { try { ctx.ai.registerCtx({ ctx: AI_CTX, name: '真题考点辅助标注', def: { think: 'low', temperature: 0.1, maxTokens: 1000 } }) } catch (e) { } },
    tools: [
      { id: PID, title: '真题情报局', icon: 'compass', mount: mount },
      { id: 'summary', title: '样本概览', ai: {
        desc: '读取指定科目的样本量、覆盖率、低样本考点和高优先级复习点',
        params: { subject: { type: 'string' } }, effect: 'read', example: { subject: 'math' },
        run: function (args, ctx) { let db = dbGet(ctx), subject = SYLLABUS[args.subject] ? args.subject : 'math'; return { subject: subject, analytics: analytics(db, subject), caution: '排名描述用户样本，不是命题概率' } }
      } },
      { id: 'search', title: '检索真题', ai: {
        desc: '按关键词、科目、考点或年份检索真题样本，返回可定位的题目 id',
        params: { q: { type: 'string' }, subject: { type: 'string' }, topicId: { type: 'string' }, year: { type: 'number' }, limit: { type: 'number' } }, effect: 'read',
        example: { q: '中值定理', subject: 'math', limit: 5 },
        run: function (args, ctx) {
          let q = flat(args.q).toLowerCase(), rows = dbGet(ctx).questions.filter(function (x) {
            if (args.subject && x.subject !== args.subject) return false
            if (args.topicId && x.topicId !== args.topicId) return false
            if (args.year && x.year !== int(args.year, 0, 2100, 0)) return false
            return !q || (x.stem + ' ' + x.topicName + ' ' + x.paper).toLowerCase().indexOf(q) >= 0
          })
          return { total: rows.length, rows: rows.slice(0, int(args.limit, 1, 20, 5)).map(function (x) { return { id: x.id, year: x.year, paper: x.paper, topicId: x.topicId, topicName: x.topicName, stem: clip(x.stem, 600), status: x.status } }) }
        }
      } },
      { id: 'create_blueprint', title: '生成蓝本', ai: {
        desc: '按指定复习小时与策略生成并保存可解释复习蓝本',
        params: { subject: { type: 'string', required: true }, hours: { type: 'number', required: true }, mode: { type: 'string' }, count: { type: 'number' } }, effect: 'write',
        example: { subject: 'math', hours: 12, mode: 'balanced', count: 8 },
        run: function (args, ctx) { let db = dbGet(ctx), subject = SYLLABUS[args.subject] ? args.subject : 'math', p = makeBlueprint(db, subject, args); dbSave(ctx, db); return { ok: true, plan: p, caution: '请结合样本量复核，不将排序当作命题预测' } }
      } }
    ],
    skills: [{ trigger: '真题分析', title: '可解释的真题覆盖分析', uses: ['app.plugin.past_paper_radar.summary', 'app.plugin.past_paper_radar.search', 'app.plugin.past_paper_radar.create_blueprint'], prompt: '用户问历年重点或复习优先级时，先读样本概览，明确样本范围和低样本点；需要题目证据时检索真题。不得把频率说成明年概率。生成蓝本是写操作，先确认科目、小时数和策略。' }],
    queries: [
      { key: 'pr-summary', label: '真题覆盖概览', run: function (ctx) { let db = dbGet(ctx); return Object.keys(SYLLABUS).map(function (s) { return { subject: s, summary: analytics(db, s) } }) } },
      { key: 'pr-gaps', label: '零覆盖考点', run: function (ctx) { let db = dbGet(ctx); return Object.keys(SYLLABUS).map(function (s) { return { subject: s, gaps: radar(db, s).filter(function (t) { return !t.count }).map(function (t) { return t.name }) } }) } }
    ],
    services: {
      importQuestion: function (ctx, q) { let db = dbGet(ctx), n = normalizeQuestion(q); if (!n) throw new Error('题目无效'); db.questions.unshift(n); dbSave(ctx, db); return n },
      summary: function (ctx, subject) { return analytics(dbGet(ctx), subject || 'math') }
    }
  }

  if (typeof window !== 'undefined' && window.__YALI_EXT_DEBUG__) {
    window.__pastPaperRadarInternals = {
      VERSION: VERSION, blankDb: blankDb, dbGet: dbGet, dbSave: dbSave,
      normalizeQuestion: normalizeQuestion, normalizePlan: normalizePlan, importStore: importStore,
      recencyWeight: recencyWeight, masteryEstimate: masteryEstimate, radar: radar,
      analytics: analytics, makeBlueprint: makeBlueprint, cooccurrence: cooccurrence,
      parseCSV: parseCSV, exportCSV: exportCSV, archiveJSON: archiveJSON, restoreJSON: restoreJSON
    }
  }

  PluginBus.register(api)
})()
