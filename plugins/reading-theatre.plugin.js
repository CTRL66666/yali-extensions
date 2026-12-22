/* reading-theatre.plugin.js — 英语阅读手术室 v1.0.0
 *
 * 闭环：原文 → 先选证据 → 锁定作答 → 揭示答案 → 标注陷阱 → 校准复盘。
 * 答案只由本地题库判定，AI 仅提供可驳回的分析建议；所有证据 quote 必须能在原文精确定位。
 * 内置文章为本插件原创示范，不冒充任何年份真题。文章、题目、作答与复盘均可离线使用。
 */
;(function () {
  'use strict'

  let VERSION = '1.0.0'
  let PID = 'reading-theatre'
  let NS = 'rt-'
  let DB_KEY = 'rtDatabase'
  let KEEP_KEY = 'rtWorkspace'
  let ACTIVE_KEY = 'rtActiveOperation'
  let UNDO_KEY = 'rtUndo'
  let AI_CTX = 'plugin.reading-theatre.review'
  let MAX_ARTICLES = 300
  let MAX_SESSIONS = 12000
  let MAX_NOTES = 3000

  let VIEWS = [
    ['overview', '术后总览'],
    ['library', '文章库'],
    ['theatre', '阅读手术台'],
    ['review', '复盘与校准'],
    ['data', '数据与备份']
  ]
  let TOPICS = ['教育', '科技', '社会', '心理', '环境', '经济', '文化', '健康', '其他']
  let QUESTION_TYPES = [
    ['detail', '事实细节'],
    ['inference', '推理判断'],
    ['main', '主旨要义'],
    ['attitude', '观点态度'],
    ['vocabulary', '词义猜测'],
    ['structure', '篇章结构']
  ]
  let TRAPS = [
    ['none', '未标注'],
    ['fabricated', '无中生有'],
    ['overreach', '过度推断'],
    ['reversal', '方向颠倒'],
    ['absolute', '绝对化表述'],
    ['part-whole', '以偏概全'],
    ['time', '时序混淆'],
    ['concept', '概念偷换'],
    ['true-irrelevant', '原文有提及但答非所问'],
    ['unknown', '尚未找到原因']
  ]
  let DEMO_ID = 'demo-attention-residue'

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function text(value) { return String(value == null ? '' : value).replace(/\r\n?/g, '\n').trim() }
  function flat(value) { return text(value).replace(/\s+/g, ' ').trim() }
  function clip(value, max) { let s = flat(value); return s.length > max ? s.slice(0, max - 1) + '…' : s }
  function num(value, fallback) { let n = Number(value); return isFinite(n) ? n : (fallback == null ? 0 : fallback) }
  function clamp(value, min, max, fallback) { return Math.max(min, Math.min(max, num(value, fallback == null ? min : fallback))) }
  function int(value, min, max, fallback) { return Math.round(clamp(value, min, max, fallback)) }
  function round(value, digits) { let p = Math.pow(10, digits || 0); return Math.round(num(value, 0) * p) / p }
  function arr(value) { return Array.isArray(value) ? value : [] }
  function uniq(values) { return values.filter(function (v, i) { return values.indexOf(v) === i }) }
  function sum(values, fn) { return values.reduce(function (total, v, i) { return total + num(fn ? fn(v, i) : v, 0) }, 0) }
  function pct(a, b) { return b ? Math.round(a * 100 / b) : null }
  function average(values) { return values.length ? sum(values) / values.length : null }
  function clone(value) { return JSON.parse(JSON.stringify(value)) }
  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9) }
  function hash(value) {
    let h = 2166136261
    value = String(value || '')
    for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 16777619) }
    return (h >>> 0).toString(36)
  }
  function dayKey(time) {
    let d = time ? new Date(time) : new Date()
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  }
  function sameQuote(a, b) { return flat(a).toLowerCase() === flat(b).toLowerCase() }
  function typeName(id) { let row = QUESTION_TYPES.find(function (t) { return t[0] === id }); return row ? row[1] : '阅读题' }
  function trapName(id) { let row = TRAPS.find(function (t) { return t[0] === id }); return row ? row[1] : id || '未标注' }
  function topicOptions(selected) { return TOPICS.map(function (t) { return '<option' + (t === selected ? ' selected' : '') + '>' + esc(t) + '</option>' }).join('') }
  function typeOptions(selected) { return QUESTION_TYPES.map(function (t) { return '<option value="' + t[0] + '"' + (t[0] === selected ? ' selected' : '') + '>' + t[1] + '</option>' }).join('') }
  function trapOptions(selected) { return TRAPS.map(function (t) { return '<option value="' + t[0] + '"' + (t[0] === selected ? ' selected' : '') + '>' + t[1] + '</option>' }).join('') }
  function wordCount(article) { return (article.paragraphs.join(' ').match(/[A-Za-z]+(?:[-’'][A-Za-z]+)*/g) || []).length }

  /* 精确证据定位：保留段落、起止偏移和原 quote，不把“意思相近”当成证据命中。 */
  function locateQuote(article, quote) {
    let needle = text(quote)
    if (!needle || needle.length < 3) return null
    for (let i = 0; i < article.paragraphs.length; i++) {
      let offset = article.paragraphs[i].indexOf(needle)
      if (offset >= 0) return { paragraph: i, start: offset, end: offset + needle.length, quote: needle }
    }
    return null
  }

  function normalizeEvidence(article, raw) {
    let seen = {}
    return arr(raw).map(function (e) {
      let located = locateQuote(article, typeof e === 'string' ? e : e && e.quote)
      return located
    }).filter(function (e) {
      if (!e || seen[e.paragraph + ':' + e.start + ':' + e.end]) return false
      seen[e.paragraph + ':' + e.start + ':' + e.end] = true
      return true
    }).slice(0, 12)
  }

  function normalizeQuestion(article, raw) {
    if (!raw || typeof raw !== 'object') return null
    let prompt = clip(raw.prompt || raw.stem, 1200)
    let options = arr(raw.options).slice(0, 6).map(function (o, i) {
      let value = typeof o === 'string' ? { text: o } : (o || {})
      return { id: String.fromCharCode(65 + i), text: clip(value.text, 800), trap: TRAPS.some(function (t) { return t[0] === value.trap }) ? value.trap : 'none' }
    }).filter(function (o) { return o.text })
    if (!prompt || options.length < 2) return null
    let answer = String(raw.answer || raw.correctAnswer || 'A').toUpperCase()
    if (!options.some(function (o) { return o.id === answer })) answer = options[0].id
    return {
      id: String(raw.id || uid('question')).slice(0, 90),
      prompt: prompt,
      type: QUESTION_TYPES.some(function (t) { return t[0] === raw.type }) ? raw.type : 'detail',
      options: options,
      answer: answer,
      evidence: normalizeEvidence(article, raw.evidence || raw.goldEvidence),
      explanation: clip(raw.explanation, 4000),
      createdAt: num(raw.createdAt, Date.now()),
      updatedAt: num(raw.updatedAt, Date.now())
    }
  }

  function normalizeArticle(raw) {
    if (!raw || typeof raw !== 'object') return null
    let title = clip(raw.title, 240)
    let paragraphs = Array.isArray(raw.paragraphs) ? raw.paragraphs : text(raw.body).split(/\n\s*\n/)
    paragraphs = paragraphs.map(function (p) { return flat(p) }).filter(Boolean).slice(0, 40)
    if (!title || paragraphs.join('').length < 40) return null
    let article = {
      id: String(raw.id || uid('article')).slice(0, 90),
      title: title,
      paragraphs: paragraphs,
      source: clip(raw.source || '用户录入', 300),
      sourceUrl: /^https?:\/\//i.test(raw.sourceUrl || '') ? String(raw.sourceUrl).slice(0, 600) : '',
      year: int(raw.year, 0, 2100, 0),
      topic: TOPICS.indexOf(raw.topic) >= 0 ? raw.topic : '其他',
      difficulty: int(raw.difficulty, 1, 5, 3),
      kind: raw.kind === 'exam' ? 'exam' : raw.kind === 'original' ? 'original' : 'practice',
      notes: clip(raw.notes, 1600),
      starred: !!raw.starred,
      createdAt: num(raw.createdAt, Date.now()),
      updatedAt: num(raw.updatedAt, Date.now()),
      questions: []
    }
    article.questions = arr(raw.questions).map(function (q) { return normalizeQuestion(article, q) }).filter(Boolean).slice(0, 30)
    return article
  }

  function normalizeSession(raw) {
    if (!raw || typeof raw !== 'object') return null
    if (!raw.articleId || !raw.questionId) return null
    let answer = String(raw.answer || '').toUpperCase().slice(0, 1)
    let confidence = int(raw.confidence, 0, 100, 50)
    let correct = !!raw.correct
    return {
      id: String(raw.id || uid('session')).slice(0, 90),
      attemptId: String(raw.attemptId || '').slice(0, 100),
      articleId: String(raw.articleId).slice(0, 90),
      questionId: String(raw.questionId).slice(0, 90),
      answer: answer,
      correctAnswer: String(raw.correctAnswer || '').toUpperCase().slice(0, 1),
      correct: correct,
      confidence: confidence,
      calibrationGap: confidence - (correct ? 100 : 0),
      evidence: arr(raw.evidence).map(function (e) {
        if (!e || !text(e.quote)) return null
        return { paragraph: int(e.paragraph, 0, 1000, 0), start: int(e.start, 0, 1000000, 0), end: int(e.end, 0, 1000000, 0), quote: text(e.quote).slice(0, 5000) }
      }).filter(Boolean).slice(0, 12),
      evidenceHit: raw.evidenceHit == null ? null : !!raw.evidenceHit,
      seconds: int(raw.seconds, 0, 86400, 0),
      readingSeconds: int(raw.readingSeconds, 0, 86400, 0),
      words: int(raw.words, 0, 100000, 0),
      trap: TRAPS.some(function (t) { return t[0] === raw.trap }) ? raw.trap : 'none',
      reflection: clip(raw.reflection, 3000),
      reviewedAt: num(raw.reviewedAt, 0),
      createdAt: num(raw.createdAt, Date.now())
    }
  }

  function blankDb(includeDemo) {
    let db = { schema: 1, articles: [], sessions: [], updatedAt: Date.now() }
    if (includeDemo !== false) db.articles.push(demoArticle())
    return db
  }

  function dbNormalize(raw, includeDemo) {
    raw = raw && typeof raw === 'object' ? raw : {}
    let seen = {}, db = {
      schema: 1,
      articles: arr(raw.articles).map(normalizeArticle).filter(function (a) {
        if (!a || seen[a.id]) return false
        seen[a.id] = true
        return true
      }).slice(0, MAX_ARTICLES),
      sessions: arr(raw.sessions).map(normalizeSession).filter(Boolean).slice(-MAX_SESSIONS),
      updatedAt: num(raw.updatedAt, Date.now())
    }
    /* 作答若指向已不存在的题目，也保留历史统计，但在复盘里明确标为已删文章/题。 */
    if (!db.articles.length && includeDemo !== false) db.articles.push(demoArticle())
    return db
  }

  function dbGet(ctx) {
    let raw = null
    try { raw = ctx.data(DB_KEY) } catch (e) { }
    return dbNormalize(raw, raw == null)
  }
  function dbSave(ctx, db) {
    db.updatedAt = Date.now()
    ctx.data(DB_KEY, dbNormalize(db, false))
    return db
  }
  function articleOf(db, id) { return db.articles.find(function (a) { return a.id === id }) }
  function questionOf(article, id) { return article ? article.questions.find(function (q) { return q.id === id }) : null }

  function demoArticle() {
    let paragraphs = [
      'Many students treat a finished task as a closed door: once the message is sent or the exercise is checked, they expect their attention to move cleanly to the next activity. Yet attention does not always follow this tidy script. A part of the mind may keep rehearsing an unanswered question or anticipating a response, even when another book is already open.',
      'This lingering activity is often called attention residue. The term does not mean that every unfinished thought is harmful. It describes a cost that can appear when people switch before they have created a credible place for the previous concern to wait. The problem is therefore not simply having several goals, but moving between them without a reliable way to resume.',
      'A brief shutdown ritual can reduce that uncertainty. Before changing tasks, a learner writes down what has been completed, what remains unresolved, and the first physical action to take on returning. The note is not a second to-do list. Its purpose is narrower: to make the next step visible enough that the mind need not repeatedly rehearse it.',
      'The ritual should not become a demand for perfect closure. Some problems genuinely require further thought, and writing a note will not solve them. What it can do is distinguish deliberate incubation from anxious repetition. A learner may choose to revisit a difficulty later without carrying an undefined worry into every intervening task.',
      'For this reason, measuring the value of a shutdown note only by immediate output would miss part of its function. Its more useful test is whether returning to the postponed task becomes easier and whether the current task receives steadier attention. A small record, in other words, serves both directions of a switch: it protects the work in front of us and preserves a trustworthy route back.'
    ]
    let article = normalizeArticle({
      id: DEMO_ID, title: 'A Place for Unfinished Thoughts', paragraphs: paragraphs,
      source: '鸦荔扩展原创示范文', kind: 'original', topic: '心理', difficulty: 3,
      notes: '原创示范，用于演示证据先行与校准流程；不是历年考研英语真题。',
      questions: [
        {
          id: 'demo-q1', prompt: 'According to the passage, what is the main purpose of a shutdown note?',
          type: 'detail', options: [
            'To replace all future to-do lists',
            'To make resuming a postponed task sufficiently clear',
            'To guarantee that every problem is solved immediately',
            'To prevent people from having more than one goal'
          ], answer: 'B', evidence: [{ quote: 'Its purpose is narrower: to make the next step visible enough that the mind need not repeatedly rehearse it.' }],
          explanation: '第三段明确限定笔记的用途：让回归时的下一步足够清楚，而非消除所有任务或目标。'
        },
        {
          id: 'demo-q2', prompt: 'What does the author imply about deliberate incubation?',
          type: 'inference', options: [
            'It is indistinguishable from anxious repetition.',
            'It should always be avoided during reading.',
            'It can coexist with postponing a difficulty intentionally.',
            'It provides an immediate solution to unresolved problems.'
          ], answer: 'C', evidence: [{ quote: 'A learner may choose to revisit a difficulty later without carrying an undefined worry into every intervening task.' }],
          explanation: '作者允许有意识地把难题留待以后思考，反对的是无边界、无返回路径的反复担忧。'
        },
        {
          id: 'demo-q3', prompt: 'Which would be the best title for the passage?',
          type: 'main', options: [
            'Why Finished Tasks Should Be Forgotten',
            'A Small Record for Two Directions of a Switch',
            'The Only Way to Improve Immediate Output',
            'The Impossibility of Paying Steady Attention'
          ], answer: 'B', evidence: [{ quote: 'A small record, in other words, serves both directions of a switch: it protects the work in front of us and preserves a trustworthy route back.' }],
          explanation: '末段总结“双向价值”：保护当前任务，也让之后返回原任务更可靠。'
        }
      ]
    })
    article.createdAt = 0
    return article
  }

  function evidenceHit(question, evidence) {
    if (!question.evidence.length) return null
    return question.evidence.some(function (gold) {
      return evidence.some(function (chosen) { return sameQuote(gold.quote, chosen.quote) })
    })
  }

  /* 提交是唯一的结算入口。UI 与 AI 写工具共用，不能绕过证据门槛或伪造统计。 */
  function settleAttempt(db, input) {
    let article = articleOf(db, input.articleId)
    if (!article) throw new Error('文章不存在，无法结算')
    let question = questionOf(article, input.questionId)
    if (!question) throw new Error('题目不存在，无法结算')
    let evidence = normalizeEvidence(article, input.evidence)
    if (!evidence.length) throw new Error('至少选择一条能在原文中精确定位的证据')
    let answer = String(input.answer || '').toUpperCase()
    if (!question.options.some(function (o) { return o.id === answer })) throw new Error('请选择一个有效选项')
    let attemptId = String(input.attemptId || '').slice(0, 100)
    if (attemptId) {
      let previous = db.sessions.find(function (s) { return s.attemptId === attemptId })
      if (previous) return { session: previous, duplicate: true }
    }
    let correct = answer === question.answer
    let confidence = int(input.confidence, 0, 100, 50)
    let record = normalizeSession({
      id: uid('attempt'), attemptId: attemptId, articleId: article.id, questionId: question.id,
      answer: answer, correctAnswer: question.answer, correct: correct,
      confidence: confidence, calibrationGap: confidence - (correct ? 100 : 0),
      evidence: evidence, evidenceHit: evidenceHit(question, evidence),
      seconds: int(input.seconds, 1, 86400, 1),
      readingSeconds: int(input.readingSeconds, 0, 86400, 0),
      words: wordCount(article), trap: input.trap || 'none', reflection: input.reflection || '',
      createdAt: Date.now()
    })
    db.sessions.push(record)
    if (db.sessions.length > MAX_SESSIONS) db.sessions = db.sessions.slice(-MAX_SESSIONS)
    return { session: record, duplicate: false }
  }

  function updateReflection(db, id, trap, reflection) {
    let session = db.sessions.find(function (s) { return s.id === id })
    if (!session) throw new Error('作答记录不存在')
    session.trap = TRAPS.some(function (t) { return t[0] === trap }) ? trap : 'unknown'
    session.reflection = clip(reflection, 3000)
    session.reviewedAt = Date.now()
    return session
  }

  function analytics(db) {
    let sessions = db.sessions
    let correct = sessions.filter(function (s) { return s.correct }).length
    let evidence = sessions.filter(function (s) { return s.evidenceHit != null })
    let hits = evidence.filter(function (s) { return s.evidenceHit }).length
    let reading = sessions.filter(function (s) { return s.readingSeconds >= 10 && s.words > 0 })
    let readingSeconds = sum(reading, function (s) { return s.readingSeconds })
    let wpm = readingSeconds ? Math.round(sum(reading, function (s) { return s.words }) * 60 / readingSeconds) : null
    let reviewed = sessions.filter(function (s) { return s.reviewedAt })
    let traps = TRAPS.filter(function (t) { return t[0] !== 'none' }).map(function (t) {
      return { id: t[0], name: t[1], count: sessions.filter(function (s) { return s.trap === t[0] }).length }
    }).filter(function (t) { return t.count }).sort(function (a, b) { return b.count - a.count })
    let paragraphs = {}
    sessions.forEach(function (s) {
      let a = articleOf(db, s.articleId), q = questionOf(a, s.questionId)
      let indices = uniq(s.evidence.map(function (e) { return e.paragraph }))
      if (!indices.length && q) indices = uniq(q.evidence.map(function (e) { return e.paragraph }))
      indices.forEach(function (p) {
        let key = s.articleId + ':' + p
        if (!paragraphs[key]) paragraphs[key] = { articleId: s.articleId, title: a ? a.title : '已删文章', paragraph: p, attempts: 0, wrong: 0, evidenceMiss: 0, seconds: 0 }
        paragraphs[key].attempts++
        if (!s.correct) paragraphs[key].wrong++
        if (s.evidenceHit === false) paragraphs[key].evidenceMiss++
        paragraphs[key].seconds += s.seconds
      })
    })
    let weak = Object.keys(paragraphs).map(function (key) {
      let p = paragraphs[key]
      p.errorRate = pct(p.wrong, p.attempts)
      p.score = Math.round(p.wrong * 35 + p.evidenceMiss * 25 + Math.min(30, p.seconds / Math.max(1, p.attempts) / 4))
      return p
    }).sort(function (a, b) { return b.score - a.score }).slice(0, 8)
    let recent = sessions.slice(-10)
    return {
      attempts: sessions.length, articles: db.articles.length,
      questions: sum(db.articles, function (a) { return a.questions.length }),
      correct: correct, accuracy: pct(correct, sessions.length),
      evidenceAttempts: evidence.length, evidenceRate: pct(hits, evidence.length),
      calibrationGap: sessions.length ? Math.round(average(sessions.map(function (s) { return s.calibrationGap }))) : null,
      overconfidence: sessions.filter(function (s) { return s.confidence >= 80 && !s.correct }).length,
      wpm: wpm, reviewed: reviewed.length, reviewRate: pct(reviewed.length, sessions.length),
      traps: traps, weakestParagraphs: weak,
      recent: recent,
      enoughCalibration: sessions.length >= 5,
      enoughReading: reading.length >= 2,
      totalMinutes: Math.round(sum(sessions, function (s) { return s.seconds }) / 60)
    }
  }

  function archiveJSON(ctx) {
    return JSON.stringify({ format: 'yali-reading-theatre', schema: 1, version: VERSION, exportedAt: new Date().toISOString(), data: dbGet(ctx) }, null, 2)
  }

  function restoreJSON(ctx, source, mode) {
    let parsed = typeof source === 'string' ? JSON.parse(source) : source
    let raw = parsed && parsed.data ? parsed.data : parsed
    if (!raw || !Array.isArray(raw.articles) || !Array.isArray(raw.sessions)) throw new Error('不是有效的阅读手术室备份')
    let incoming = dbNormalize(raw, false)
    let current = dbGet(ctx)
    keep(ctx, UNDO_KEY, JSON.stringify(current))
    if (mode === 'replace') { dbSave(ctx, incoming); return { articles: incoming.articles.length, sessions: incoming.sessions.length, addedArticles: incoming.articles.length, addedSessions: incoming.sessions.length } }
    let articles = {}, sessions = {}
    current.articles.forEach(function (a) { articles[a.id] = true })
    current.sessions.forEach(function (s) { sessions[s.id] = true; if (s.attemptId) sessions['token:' + s.attemptId] = true })
    let addedArticles = 0, addedSessions = 0
    incoming.articles.forEach(function (a) {
      if (!articles[a.id]) { current.articles.push(a); articles[a.id] = true; addedArticles++ }
    })
    incoming.sessions.forEach(function (s) {
      if (!sessions[s.id] && !(s.attemptId && sessions['token:' + s.attemptId])) {
        current.sessions.push(s); sessions[s.id] = true; addedSessions++
      }
    })
    dbSave(ctx, current)
    return { addedArticles: addedArticles, addedSessions: addedSessions, articles: current.articles.length, sessions: current.sessions.length }
  }

  function undo(ctx) {
    let raw = null
    try { raw = keep(ctx, UNDO_KEY) } catch (e) { }
    if (!raw) throw new Error('没有可撤销的删除或整档恢复')
    ctx.data(DB_KEY, JSON.parse(raw))
    keep(ctx, UNDO_KEY, null)
  }

  function markdownReport(db) {
    let a = analytics(db), lines = [
      '# 英语阅读手术室 · 复盘报告', '',
      '> 生成日期：' + dayKey() + '。准确率与证据率只描述本档案，不推断未来考试表现。', '',
      '## 总览', '',
      '| 指标 | 结果 | 口径 |', '|---|---:|---|',
      '| 作答次数 | ' + a.attempts + ' | 每次锁定答案只记一次 |',
      '| 正确率 | ' + (a.accuracy == null ? '—' : a.accuracy + '%') + ' | 本地标准答案 |',
      '| 证据命中率 | ' + (a.evidenceRate == null ? '—' : a.evidenceRate + '%') + ' | 仅计有标准证据的 ' + a.evidenceAttempts + ' 次作答 |',
      '| 预测－实际校准差 | ' + (a.calibrationGap == null ? '—' : a.calibrationGap) + ' | 置信度减去实际得分（0/100） |',
      '| 有效阅读速度 | ' + (a.wpm == null ? '—' : a.wpm + ' WPM') + ' | 仅计首次阅读 ≥10 秒的记录 |',
      '| 复盘完成率 | ' + (a.reviewRate == null ? '—' : a.reviewRate + '%') + ' | 标注陷阱或写下反思 |', '',
      '## 高频陷阱', ''
    ]
    if (a.traps.length) a.traps.forEach(function (t) { lines.push('- **' + t.name + '**：' + t.count + ' 次') })
    else lines.push('- 尚无标注；答错后补一条“为什么这个选项有吸引力”。')
    lines.push('', '## 薄弱段落', '')
    if (a.weakestParagraphs.length) a.weakestParagraphs.forEach(function (p) {
      lines.push('- **' + p.title.replace(/[\r\n]/g, ' ') + ' · P' + (p.paragraph + 1) + '**：' + p.attempts + ' 次作答，错误 ' + p.wrong + '，证据未中 ' + p.evidenceMiss + '。')
    })
    else lines.push('- 还没有带证据定位的作答。')
    lines.push('', '## 最近作答', '')
    db.sessions.slice(-20).reverse().forEach(function (s) {
      let article = articleOf(db, s.articleId), q = questionOf(article, s.questionId)
      lines.push('### ' + new Date(s.createdAt).toLocaleString() + ' · ' + (article ? article.title : '已删文章'), '',
        '- 题目：' + (q ? q.prompt : '原题已删除'),
        '- 作答：' + s.answer + '；结果：' + (s.correct ? '正确' : '错误') + '；前置信度：' + s.confidence + '%',
        '- 证据：' + (s.evidenceHit == null ? '本题未设标准证据，不判命中' : s.evidenceHit ? '命中' : '未命中'),
        '- 陷阱：' + trapName(s.trap),
        '- 反思：' + (s.reflection || '未填写'), '')
    })
    return lines.join('\n')
  }

  function analyzeAI(ctx, article, question, session) {
    let payload = {
      article: article.paragraphs.map(function (p, i) { return { paragraph: i + 1, text: p } }),
      question: { prompt: question.prompt, type: question.type, options: question.options, answer: question.answer, goldEvidence: question.evidence, explanation: question.explanation },
      attempt: { answer: session.answer, correct: session.correct, confidence: session.confidence, evidence: session.evidence, evidenceHit: session.evidenceHit }
    }
    let sys = '你是英语阅读证据分析员。只返回 JSON：{"summary":"100字内诊断","evidenceQuotes":["原文逐字quote"],"trapId":"fabricated/overreach/reversal/absolute/part-whole/time/concept/true-irrelevant/unknown","nextAction":"一个可执行复测动作"}。quote 必须逐字来自某个段落，不得改写、拼接或创造；无法确认就返回空数组。只能根据给定文章与作答分析。'
    return ctx.ai.json(sys, JSON.stringify(payload), { ctx: AI_CTX }).then(function (r) {
      r = r || {}
      return {
        summary: clip(r.summary, 300),
        evidence: normalizeEvidence(article, r.evidenceQuotes),
        rejectedEvidence: arr(r.evidenceQuotes).filter(function (q) { return !locateQuote(article, q) }).length,
        trap: TRAPS.some(function (t) { return t[0] === r.trapId }) ? r.trapId : 'unknown',
        nextAction: clip(r.nextAction, 300)
      }
    })
  }

  function initialState(ctx) {
    let kept = null
    try { kept = keep(ctx, KEEP_KEY) } catch (e) { }
    kept = kept && typeof kept === 'object' ? kept : {}
    return {
      view: VIEWS.some(function (v) { return v[0] === kept.view }) ? kept.view : 'overview',
      articleId: String(kept.articleId || ''), query: String(kept.query || ''), topic: String(kept.topic || ''),
      modal: '', draft: null, message: '', busy: false, resultId: '', aiAnalysis: null
    }
  }
  function keep(ctx, key, value) {
    let slot = ctx.keep, write = arguments.length >= 3
    if (slot && typeof slot.get === 'function') return write ? slot.set(key, value) : slot.get(key)
    if (typeof slot === 'function') return write ? slot(key, value) : slot(key)
    return null
  }
  function keepState(ctx, S) { try { keep(ctx, KEEP_KEY, { view: S.view, articleId: S.articleId, query: S.query, topic: S.topic }) } catch (e) { } }

  function startOperation(ctx, articleId) {
    let db = dbGet(ctx), article = articleOf(db, articleId)
    if (!article) throw new Error('请选择一篇文章')
    if (!article.questions.length) throw new Error('先为这篇文章添加至少一道题')
    let active = {
      articleId: articleId, questionIndex: 0, answer: '', confidence: 50, evidence: [],
      startedAt: Date.now(), questionStartedAt: Date.now(), readingSeconds: 0,
      submitted: false, sessionId: '', attemptId: uid('attempt-token'), selection: ''
    }
    keep(ctx, ACTIVE_KEY, active)
    return active
  }

  function activeOf(ctx) {
    let raw = null
    try { raw = keep(ctx, ACTIVE_KEY) } catch (e) { }
    if (!raw || !raw.articleId) return null
    return {
      articleId: raw.articleId, questionIndex: int(raw.questionIndex, 0, 100, 0), answer: String(raw.answer || ''),
      confidence: int(raw.confidence, 0, 100, 50), evidence: arr(raw.evidence),
      startedAt: num(raw.startedAt, Date.now()), questionStartedAt: num(raw.questionStartedAt, Date.now()),
      readingSeconds: int(raw.readingSeconds, 0, 86400, 0), submitted: !!raw.submitted,
      sessionId: String(raw.sessionId || ''), attemptId: String(raw.attemptId || uid('attempt-token')), selection: ''
    }
  }

  function secondsSince(time) { return Math.max(1, Math.round((Date.now() - time) / 1000)) }

  function css() {
    return `
.rt-root{--rt-accent:#386d75;--rt-gold:#b4864c;--rt-paper:#faf8f2;color:var(--text);font-size:13px;line-height:1.6;max-width:1460px;margin:0 auto}
.rt-root *{box-sizing:border-box}.rt-shell{background:var(--bg);border:1px solid var(--line);border-radius:24px;overflow:hidden;box-shadow:0 15px 50px rgba(39,57,65,.05)}
.rt-hero{padding:28px 30px;background:linear-gradient(135deg,color-mix(in srgb,var(--rt-accent) 10%,var(--card)),var(--card));border-bottom:1px solid var(--line);position:relative;overflow:hidden}
.rt-hero:after{content:'E v i d e n c e';position:absolute;right:20px;bottom:-14px;font:italic 48px Georgia,serif;opacity:.045;pointer-events:none;white-space:nowrap}
.rt-kicker{font-size:9px;letter-spacing:.22em;text-transform:uppercase;color:var(--rt-accent);font-weight:800}.rt-title{font:700 30px/1.25 Georgia,'Noto Serif SC',serif;margin:7px 0}.rt-sub{max-width:790px;color:var(--muted);font-size:12px;line-height:1.85;margin:0}
.rt-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:18px;position:relative;z-index:1}.rt-btn{border:1px solid var(--line);border-radius:9px;padding:8px 13px;background:var(--card);color:var(--text);font:inherit;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:transform .15s,border-color .15s,background .15s}
.rt-btn:hover{transform:translateY(-1px);border-color:var(--rt-accent)}.rt-btn.primary{background:var(--rt-accent);color:#fff;border-color:var(--rt-accent)}.rt-btn.gold{color:var(--rt-gold);border-color:color-mix(in srgb,var(--rt-gold) 40%,var(--line))}.rt-btn.danger{color:#b55450}.rt-btn:disabled{opacity:.4;cursor:not-allowed;transform:none}
.rt-nav{display:flex;gap:3px;overflow-x:auto;padding:10px 20px;background:var(--card);border-bottom:1px solid var(--line);scrollbar-width:thin}.rt-nav button{border:0;background:transparent;color:var(--muted);padding:9px 15px;white-space:nowrap;border-radius:9px;font:inherit;font-size:11px;cursor:pointer}.rt-nav button.on{background:color-mix(in srgb,var(--rt-accent) 10%,var(--card));color:var(--rt-accent);font-weight:800}
.rt-body{padding:22px}.rt-grid{display:grid;gap:14px}.rt-cols-4{grid-template-columns:repeat(4,minmax(0,1fr))}.rt-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}.rt-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.rt-card{background:var(--card);border:1px solid var(--line);border-radius:15px;padding:17px;min-width:0}.rt-card-title{font-size:14px;font-weight:800;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:10px}.rt-card-title small{font-weight:400;color:var(--muted);font-size:10px}
.rt-stat{position:relative;overflow:hidden}.rt-num{font:700 29px Georgia,serif;color:var(--rt-accent);margin-bottom:3px}.rt-label{font-weight:700;font-size:11px}.rt-note{font-size:10px;color:var(--muted);line-height:1.7}.rt-callout{padding:12px 14px;border-radius:11px;border:1px solid color-mix(in srgb,var(--rt-accent) 22%,var(--line));background:color-mix(in srgb,var(--rt-accent) 5%,var(--card));font-size:11px;line-height:1.8;margin-bottom:13px}.rt-callout.warn{border-color:color-mix(in srgb,var(--rt-gold) 35%,var(--line));background:color-mix(in srgb,var(--rt-gold) 7%,var(--card))}
.rt-filter{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:15px}.rt-input,.rt-select,.rt-textarea{width:100%;border:1px solid var(--line);background:var(--bg);color:var(--text);border-radius:9px;padding:9px 10px;font:inherit;font-size:12px;outline:none}.rt-input:focus,.rt-select:focus,.rt-textarea:focus{border-color:var(--rt-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--rt-accent) 8%,transparent)}.rt-textarea{resize:vertical;min-height:90px;line-height:1.7}.rt-select{width:auto;max-width:100%}.rt-filter .rt-input{flex:1;min-width:180px;max-width:370px}
.rt-field{margin:12px 0}.rt-field label{display:block;font-size:11px;font-weight:700;margin-bottom:6px}.rt-hint{color:var(--muted);font-size:10px;margin-top:5px}.rt-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}.rt-form-grid.thirds{grid-template-columns:repeat(3,minmax(0,1fr))}
.rt-article-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(275px,1fr));gap:13px}.rt-article{position:relative;display:flex;flex-direction:column;min-height:215px;transition:transform .15s,border-color .15s}.rt-article:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--rt-accent) 40%,var(--line))}.rt-article h3{font:700 17px/1.45 Georgia,serif;margin:8px 0}.rt-article p{color:var(--muted);font-size:11px;line-height:1.7;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.rt-article-foot{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:12px}
.rt-tag{display:inline-flex;align-items:center;border-radius:99px;padding:2px 7px;font-size:9px;background:var(--bg);border:1px solid var(--line);color:var(--muted);margin:1px}.rt-tag.accent{color:var(--rt-accent);background:color-mix(in srgb,var(--rt-accent) 7%,var(--card))}.rt-tag.gold{color:var(--rt-gold)}
.rt-empty{border:1px dashed var(--line);padding:38px 18px;text-align:center;border-radius:14px;color:var(--muted);background:var(--bg)}.rt-empty b{display:block;color:var(--text);margin-bottom:7px}.rt-empty p{font-size:11px;max-width:480px;margin:0 auto 14px}
.rt-theatre-head{display:flex;justify-content:space-between;gap:15px;align-items:flex-start;margin-bottom:15px}.rt-theatre-title{font:700 22px Georgia,serif;margin:4px 0}.rt-timer{font-variant-numeric:tabular-nums;color:var(--rt-accent);white-space:nowrap;border:1px solid var(--line);border-radius:10px;padding:7px 10px;background:var(--card)}
.rt-split{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(330px,.92fr);gap:17px;align-items:start}.rt-passage{background:var(--rt-paper);color:#273538;padding:25px;border:1px solid #e2ded2;border-radius:16px}.rt-paragraph{font:16px/1.95 Georgia,'Times New Roman',serif;margin:0 0 20px;position:relative;padding:10px;border-radius:9px;transition:background .15s}.rt-paragraph:hover{background:rgba(56,109,117,.045)}.rt-pnum{font:10px/1.5 system-ui,sans-serif;color:#778487;display:block;margin-bottom:5px;letter-spacing:.1em}.rt-evidence-btn{display:block;margin-top:8px;font:10px system-ui,sans-serif;border:0;background:transparent;color:var(--rt-accent);cursor:pointer;padding:3px 0}.rt-paragraph.has-evidence{background:rgba(180,134,76,.08);box-shadow:inset 3px 0 var(--rt-gold)}.rt-paragraph mark{background:rgba(210,177,105,.35);color:inherit;border-radius:2px;padding:1px 0}
.rt-question-panel{position:sticky;top:12px}.rt-question{font-size:15px;line-height:1.75;font-weight:750;margin-bottom:14px}.rt-option{width:100%;display:grid;grid-template-columns:25px 1fr;gap:8px;text-align:left;padding:10px;margin:7px 0;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--text);font:inherit;font-size:11px;cursor:pointer;line-height:1.65}.rt-option .rt-letter{font:700 13px Georgia,serif;color:var(--muted)}.rt-option.selected{border-color:var(--rt-accent);background:color-mix(in srgb,var(--rt-accent) 7%,var(--card))}.rt-option.selected .rt-letter{color:var(--rt-accent)}.rt-option.correct{border-color:#4b9271;background:color-mix(in srgb,#4b9271 8%,var(--card))}.rt-option.wrong{border-color:#bd6059;background:color-mix(in srgb,#bd6059 7%,var(--card))}.rt-option:disabled{cursor:default}
.rt-confidence{margin:16px 0}.rt-confidence label{display:flex;justify-content:space-between;font-size:11px}.rt-confidence input{width:100%;accent-color:var(--rt-accent);margin-top:9px}.rt-confidence-marks{display:flex;justify-content:space-between;font-size:9px;color:var(--muted)}
.rt-evidence-list{display:grid;gap:6px;margin:10px 0}.rt-evidence-chip{padding:8px 10px;border-left:3px solid var(--rt-gold);background:color-mix(in srgb,var(--rt-gold) 6%,var(--card));font:11px/1.6 Georgia,serif;border-radius:0 8px 8px 0}.rt-evidence-chip button{float:right;border:0;background:transparent;color:var(--muted);cursor:pointer}.rt-evidence-chip small{display:block;font:9px system-ui,sans-serif;color:var(--muted)}
.rt-result{border-radius:12px;padding:13px;margin:14px 0;background:var(--bg);border:1px solid var(--line)}.rt-result.good{border-color:#68a286}.rt-result.bad{border-color:#cb7a74}.rt-result-title{font-size:16px;font-weight:800}.rt-result-metrics{display:flex;gap:12px;flex-wrap:wrap;font-size:10px;color:var(--muted);margin:7px 0}.rt-explanation{font-size:11px;line-height:1.8;margin-top:10px;white-space:pre-wrap}
.rt-step{display:flex;align-items:center;gap:8px;margin:11px 0;color:var(--muted);font-size:10px}.rt-step i{width:21px;height:21px;border-radius:50%;border:1px solid var(--line);display:grid;place-items:center;font-style:normal}.rt-step.done{color:var(--rt-accent)}.rt-step.done i{background:var(--rt-accent);border-color:var(--rt-accent);color:#fff}
.rt-bar-row{display:grid;grid-template-columns:100px 1fr 35px;gap:10px;align-items:center;font-size:10px;margin:11px 0}.rt-bar{height:7px;border-radius:9px;background:var(--line);overflow:hidden}.rt-bar i{display:block;height:100%;border-radius:9px;background:var(--rt-accent);min-width:1px}
.rt-session{border:1px solid var(--line);border-radius:13px;background:var(--card);padding:14px;margin:10px 0}.rt-session-head{display:flex;justify-content:space-between;gap:10px}.rt-session-title{font-weight:750;font-size:12px;line-height:1.65}.rt-session-meta{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.rt-session blockquote{margin:9px 0;padding:9px 11px;border-left:2px solid var(--rt-gold);background:var(--bg);font:11px/1.7 Georgia,serif}.rt-reflection{white-space:pre-wrap;font-size:11px;line-height:1.8;margin-top:9px}
.rt-table-wrap{overflow:auto}.rt-table{border-collapse:collapse;width:100%;font-size:11px}.rt-table th,.rt-table td{text-align:left;border-bottom:1px solid var(--line);padding:9px 8px;vertical-align:top}.rt-table th{color:var(--muted);font-size:10px;white-space:nowrap}
.rt-modal{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(17,30,35,.48);backdrop-filter:blur(5px)}.rt-dialog{width:min(830px,100%);max-height:91vh;overflow:auto;padding:22px;background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:18px;box-shadow:0 30px 90px rgba(0,0,0,.25)}.rt-dialog-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:15px}.rt-dialog-title{font:700 19px Georgia,'Noto Serif SC',serif}.rt-close{border:0;background:transparent;color:var(--muted);font-size:22px;cursor:pointer}.rt-dialog-actions{display:flex;justify-content:flex-end;gap:8px;border-top:1px solid var(--line);padding-top:14px;margin-top:16px}
.rt-option-editor{display:grid;grid-template-columns:25px 1fr 145px;gap:7px;margin:7px 0;align-items:center}.rt-option-editor .rt-select{width:100%;font-size:10px;padding:8px 5px}.rt-hidden{display:none!important}.rt-toast{position:fixed;right:20px;bottom:20px;z-index:10001;padding:11px 15px;border-radius:10px;background:var(--text);color:var(--card);font-size:11px;box-shadow:0 15px 40px rgba(0,0,0,.2);max-width:min(450px,calc(100vw - 40px))}
.rt-foot{display:flex;justify-content:space-between;gap:12px;border-top:1px solid var(--line);padding-top:13px;margin-top:20px;color:var(--muted);font-size:10px}.rt-section-gap{margin-top:15px}.rt-spark{display:flex;align-items:flex-end;gap:5px;height:70px;padding-top:10px}.rt-spark i{flex:1;min-width:5px;background:var(--rt-accent);opacity:.65;border-radius:3px 3px 0 0;position:relative}.rt-spark i.bad{background:#bd716b}.rt-spark small{position:absolute;bottom:-17px;left:50%;transform:translateX(-50%);font-size:8px;color:var(--muted)}
body[data-theme='night'] .rt-passage{background:#e8e2d7;color:#263033}body[data-theme='night'] .rt-shell,body[data-theme='gold'] .rt-shell{box-shadow:none}
@media(max-width:1000px){.rt-cols-4{grid-template-columns:repeat(2,minmax(0,1fr))}.rt-split{grid-template-columns:1fr}.rt-question-panel{position:static}.rt-cols-3{grid-template-columns:1fr 1fr}}
@media(max-width:580px){.rt-shell{border-radius:15px}.rt-hero{padding:21px 17px}.rt-title{font-size:25px}.rt-body{padding:12px}.rt-cols-2,.rt-cols-3,.rt-cols-4,.rt-form-grid,.rt-form-grid.thirds{grid-template-columns:1fr}.rt-theatre-head{flex-direction:column}.rt-passage{padding:12px}.rt-paragraph{font-size:15px;line-height:1.9;padding:8px 4px}.rt-article-list{grid-template-columns:1fr}.rt-modal{padding:7px}.rt-dialog{padding:15px}.rt-option-editor{grid-template-columns:23px 1fr}.rt-option-editor .rt-select{grid-column:2}.rt-foot{flex-direction:column}.rt-actions .rt-btn{flex:1}.rt-nav{padding:8px}.rt-nav button{padding:8px 11px}.rt-bar-row{grid-template-columns:80px 1fr 30px}}
@media(prefers-reduced-motion:reduce){.rt-root *{transition:none!important}}
`
  }

  function btn(label, action, cls, id) {
    return '<button class="rt-btn ' + (cls || '') + '" data-rt-act="' + action + '"' + (id != null ? ' data-id="' + esc(id) + '"' : '') + '>' + label + '</button>'
  }
  function stat(value, label, note) { return '<div class="rt-card rt-stat"><div class="rt-num">' + value + '</div><div class="rt-label">' + label + '</div><div class="rt-note">' + note + '</div></div>' }
  function empty(title, note, action) { return '<div class="rt-empty"><b>' + title + '</b><p>' + note + '</p>' + (action || '') + '</div>' }

  function statsHTML(a) {
    return '<div class="rt-grid rt-cols-4">'
      + stat(a.accuracy == null ? '—' : a.accuracy + '%', '作答正确率', a.attempts + ' 次锁定作答 · ' + a.totalMinutes + ' 分钟')
      + stat(a.evidenceRate == null ? '—' : a.evidenceRate + '%', '标准证据命中率', a.evidenceAttempts + ' 次可判证据作答')
      + stat(a.calibrationGap == null ? '—' : (a.calibrationGap > 0 ? '+' : '') + a.calibrationGap, '预测－实际校准差', a.enoughCalibration ? '正数表示整体偏向过度自信' : '至少 5 次后再看趋势')
      + stat(a.wpm == null ? '—' : a.wpm, '有效阅读 WPM', a.enoughReading ? '只计首次阅读 ≥10 秒' : '样本少，不据此评价阅读水平') + '</div>'
  }

  function overviewHTML(db) {
    let a = analytics(db), first = articleOf(db, SafeState.articleId) || db.articles[0]
    let out = [statsHTML(a), '<div class="rt-grid rt-cols-2 rt-section-gap"><section class="rt-card"><div class="rt-card-title">开始一台阅读手术 <small>先证据，后答案</small></div>']
    if (first) {
      out.push('<h3 style="font:700 20px Georgia,serif;margin:8px 0">' + esc(first.title) + '</h3><p class="rt-note">' + first.paragraphs.length + ' 段 · ' + wordCount(first) + ' 词 · ' + first.questions.length + ' 题 · ' + esc(first.source) + '</p><div class="rt-callout" style="margin-top:14px">作答时答案和解析默认隐藏。必须先选一条原文证据、一个选项和前置信度，才能锁定作答。</div>' + btn('进入手术台', 'start', 'primary', first.id) + ' ' + btn('挑另一篇', 'go-library'))
    } else out.push(empty('先建立一篇文章', '录入原文与至少一道题后，就能完整离线作答。', btn('新建文章', 'new-article', 'primary')))
    out.push('</section><section class="rt-card"><div class="rt-card-title">最近十次作答 <small>绿=对，红=错</small></div>')
    if (a.recent.length) {
      out.push('<div class="rt-spark" style="margin-bottom:23px">' + a.recent.map(function (s) { return '<i class="' + (s.correct ? '' : 'bad') + '" style="height:' + Math.max(10, s.confidence * .5) + 'px" title="置信度 ' + s.confidence + '%，' + (s.correct ? '正确' : '错误') + '"><small>' + s.confidence + '</small></i>' }).join('') + '</div><p class="rt-note">柱高是作答前置信度，不是得分。高置信度错题最值得复盘：当前有 <b>' + a.overconfidence + '</b> 次 ≥80% 置信但答错。</p>')
    } else out.push(empty('还没有校准数据', '不要先自评“阅读差”。完成几次带置信度的作答，再看自己的误判发生在哪里。'))
    out.push('</section></div><div class="rt-grid rt-cols-2 rt-section-gap"><section class="rt-card"><div class="rt-card-title">选项陷阱谱系 <small>' + a.reviewed + ' 次已复盘</small></div>')
    if (a.traps.length) {
      let max = Math.max.apply(null, a.traps.map(function (t) { return t.count }))
      a.traps.slice(0, 7).forEach(function (t) { out.push('<div class="rt-bar-row"><span>' + esc(t.name) + '</span><div class="rt-bar"><i style="width:' + Math.round(t.count * 100 / max) + '%"></i></div><span>' + t.count + '</span></div>') })
    } else out.push(empty('陷阱尚未标注', '每次作答后选择“我为什么被干扰项吸引”，这里才会出现可行动的谱系。'))
    out.push('</section><section class="rt-card"><div class="rt-card-title">需要回看的段落 <small>错误 + 证据未中 + 用时</small></div>')
    if (a.weakestParagraphs.length) {
      a.weakestParagraphs.slice(0, 5).forEach(function (p) { out.push('<div class="rt-callout"><b>' + esc(p.title) + ' · P' + (p.paragraph + 1) + '</b><br><span class="rt-note">' + p.attempts + ' 次作答 / 错 ' + p.wrong + ' / 证据未中 ' + p.evidenceMiss + '</span><br>' + btn('回到这篇文章', 'start', '', p.articleId) + '</div>') })
    } else out.push(empty('暂无薄弱段落排序', '没有样本时不生成虚假的“薄弱点”。'))
    out.push('</section></div>')
    return out.join('')
  }

  function libraryHTML(db, S) {
    let list = db.articles.filter(function (a) {
      let q = S.query.toLowerCase()
      return (!S.topic || a.topic === S.topic) && (!q || flat(a.title + ' ' + a.paragraphs.join(' ') + ' ' + a.source).toLowerCase().indexOf(q) >= 0)
    })
    let out = ['<div class="rt-filter"><input class="rt-input" data-rt-filter="query" value="' + esc(S.query) + '" placeholder="搜索标题、原文或来源"><select class="rt-select" data-rt-filter="topic"><option value="">全部主题</option>' + topicOptions(S.topic) + '</select>' + btn('新建文章', 'new-article', 'primary') + '</div>']
    if (!list.length) out.push(empty('没有匹配的文章', '可以清空筛选，或录入一篇新文章。', btn('清空筛选', 'clear-filter')))
    else out.push('<div class="rt-article-list">' + list.map(function (a) {
      let attempts = db.sessions.filter(function (s) { return s.articleId === a.id })
      return '<article class="rt-card rt-article"><div><span class="rt-tag accent">' + esc(a.topic) + '</span><span class="rt-tag">' + (a.kind === 'original' ? '原创示范' : a.kind === 'exam' ? '真题录入' : '练习材料') + '</span><span class="rt-tag">难度 ' + a.difficulty + '/5</span></div><h3>' + (a.starred ? '★ ' : '') + esc(a.title) + '</h3><p>' + esc(clip(a.paragraphs[0], 210)) + '</p><div class="rt-note">P1–P' + a.paragraphs.length + ' · ' + wordCount(a) + ' 词 · ' + a.questions.length + ' 题 · ' + attempts.length + ' 次作答<br>来源：' + esc(a.source) + (a.year ? ' · ' + a.year : '') + '</div><div class="rt-article-foot">' + btn('开始作答', 'start', 'primary', a.id) + btn(a.questions.length ? '题目管理' : '先添加题目', 'edit-questions', '', a.id) + btn('编辑', 'edit-article', '', a.id) + btn(a.starred ? '取消星标' : '星标', 'star-article', '', a.id) + btn('删除', 'delete-article', 'danger', a.id) + '</div></article>'
    }).join('') + '</div>')
    return out.join('')
  }

  function highlightedParagraph(p, evidence) {
    let marks = evidence.filter(function (e) { return e.paragraph === p.index }).sort(function (a, b) { return b.start - a.start })
    let html = esc(p.text)
    /* 对转义后字符串回插不安全；这里使用原文片段数组逐段转义，保证 quote 不会改变 DOM。 */
    let parts = [], cursor = 0
    marks.sort(function (a, b) { return a.start - b.start }).forEach(function (e) {
      if (e.start < cursor || e.end > p.text.length) return
      parts.push(esc(p.text.slice(cursor, e.start)), '<mark>', esc(p.text.slice(e.start, e.end)), '</mark>')
      cursor = e.end
    })
    parts.push(esc(p.text.slice(cursor)))
    return parts.join('')
  }

  function theatreHTML(db, ctx, S, active) {
    if (!active) {
      let ready = db.articles.filter(function (a) { return a.questions.length })
      return '<div class="rt-card"><div class="rt-card-title">选择下一台手术 <small>作答进度本机保存</small></div>' + (ready.length ? '<div class="rt-article-list">' + ready.map(function (a) { return '<article class="rt-card rt-article"><h3>' + esc(a.title) + '</h3><p>' + esc(clip(a.paragraphs[0], 160)) + '</p><div class="rt-note">' + a.questions.length + ' 题 · ' + wordCount(a) + ' 词 · ' + esc(a.source) + '</div><div class="rt-article-foot">' + btn('开始', 'start', 'primary', a.id) + '</div></article>' }).join('') + '</div>' : empty('尚无可作答文章', '先进入文章库，为文章添加题目与标准证据。', btn('去文章库', 'go-library', 'primary'))) + '</div>'
    }
    let article = articleOf(db, active.articleId)
    if (!article) return empty('这篇文章已被删除', '历史作答仍保留在复盘里。可以清除当前进度后选择另一篇。', btn('清除进度', 'abandon', 'primary'))
    let question = questionOf(article, article.questions[active.questionIndex] && article.questions[active.questionIndex].id)
    if (!question) return empty('题目已被移除', '清除当前进度后可重新开始。', btn('清除进度', 'abandon', 'primary'))
    let session = db.sessions.find(function (s) { return s.id === active.sessionId })
    let evidence = normalizeEvidence(article, active.evidence)
    let out = ['<div class="rt-theatre-head"><div><div class="rt-kicker">EVIDENCE BEFORE ANSWER · ' + (active.questionIndex + 1) + ' / ' + article.questions.length + '</div><h2 class="rt-theatre-title">' + esc(article.title) + '</h2><div class="rt-note">' + esc(article.source) + ' · ' + wordCount(article) + ' 词 · 首次阅读与逐题计时分开</div></div><div><div class="rt-timer" data-rt-timer>00:00</div><div style="margin-top:7px">' + btn('暂离手术台', 'go-library') + ' ' + btn('清除进度', 'abandon', 'danger') + '</div></div></div>']
    out.push('<div class="rt-split"><section class="rt-passage"><div class="rt-callout warn"><b>证据采集：</b>先划选一段连续原文，再点“采用划选证据”；也可采用整段。证据必须逐字来自原文，不能凭印象拼接。</div>')
    article.paragraphs.forEach(function (p, i) {
      out.push('<div class="rt-paragraph' + (evidence.some(function (e) { return e.paragraph === i }) ? ' has-evidence' : '') + '" data-rt-paragraph="' + i + '"><span class="rt-pnum">PARAGRAPH ' + (i + 1) + '</span><span data-rt-text>' + highlightedParagraph({ index: i, text: p }, evidence) + '</span><button class="rt-evidence-btn" data-rt-act="select-paragraph" data-id="' + i + '"' + (active.submitted ? ' disabled' : '') + '>＋ 采用整段证据</button><button class="rt-evidence-btn" data-rt-act="select-text" data-id="' + i + '"' + (active.submitted ? ' disabled' : '') + '>⌁ 采用划选证据</button></div>')
    })
    out.push('</section><aside class="rt-card rt-question-panel"><div class="rt-kicker">' + esc(typeName(question.type)) + '</div><div class="rt-question">' + esc(question.prompt) + '</div>')
    question.options.forEach(function (o) {
      let cls = active.answer === o.id ? ' selected' : ''
      if (session && o.id === question.answer) cls += ' correct'
      if (session && o.id === session.answer && !session.correct) cls += ' wrong'
      out.push('<button class="rt-option' + cls + '" data-rt-answer="' + o.id + '"' + (active.submitted ? ' disabled' : '') + '><span class="rt-letter">' + o.id + '</span><span>' + esc(o.text) + '</span></button>')
    })
    out.push('<div class="rt-step' + (evidence.length ? ' done' : '') + '"><i>' + (evidence.length ? '✓' : '1') + '</i><span>选定能支持答案的原文证据</span></div><div class="rt-evidence-list">')
    evidence.forEach(function (e) { out.push('<div class="rt-evidence-chip">' + (active.submitted ? '' : '<button data-rt-act="remove-evidence" data-id="' + e.paragraph + ':' + e.start + '" aria-label="移除证据">×</button>') + '<small>P' + (e.paragraph + 1) + ' · 原文 ' + e.start + '–' + e.end + '</small>“' + esc(clip(e.quote, 280)) + '”</div>') })
    if (!evidence.length) out.push('<div class="rt-note">尚未采集证据。锁定按钮会保持禁用。</div>')
    out.push('</div><div class="rt-step' + (active.answer ? ' done' : '') + '"><i>' + (active.answer ? '✓' : '2') + '</i><span>锁定选项与作答前置信度</span></div>')
    if (!active.submitted) {
      out.push('<div class="rt-confidence"><label><span>我有多确定？</span><output data-rt-confidence-output>' + active.confidence + '%</output></label><input type="range" min="0" max="100" step="5" value="' + active.confidence + '" data-rt-confidence><div class="rt-confidence-marks"><span>纯猜</span><span>犹豫</span><span>非常确定</span></div></div>')
      out.push('<button class="rt-btn primary" style="width:100%" data-rt-act="submit"' + ((!active.answer || !evidence.length) ? ' disabled' : '') + '>锁定作答并揭示答案</button><div class="rt-hint" style="text-align:center;margin-top:8px">提交后不能改这次答案；进入下一题再重新判断。</div>')
    } else if (session) {
      out.push('<div class="rt-result ' + (session.correct ? 'good' : 'bad') + '"><div class="rt-result-title">' + (session.correct ? '路线成立' : '发现断点') + ' · 正确答案 ' + esc(question.answer) + '</div><div class="rt-result-metrics"><span>你的作答 ' + esc(session.answer) + '</span><span>置信 ' + session.confidence + '%</span><span>证据 ' + (session.evidenceHit == null ? '未设判定' : session.evidenceHit ? '命中' : '未命中') + '</span><span>' + session.seconds + ' 秒</span></div><div class="rt-explanation">' + esc(question.explanation || '本题暂未填写解析。请对照标准证据，补写“哪个词排除了干扰项”。') + '</div></div>')
      out.push('<div class="rt-field"><label>这次被哪种陷阱影响？</label><select class="rt-select" style="width:100%" data-rt-trap>' + trapOptions(session.trap) + '</select></div><div class="rt-field"><label>一句可复用复盘</label><textarea class="rt-textarea" rows="3" data-rt-reflection placeholder="例：我把 may 读成 must，过度推断；下次圈出情态动词。">' + esc(session.reflection) + '</textarea></div>' + btn('保存复盘', 'save-reflection', 'primary', session.id) + ' ' + btn('AI 证据分析', 'ai-review', '', session.id))
      if (S.aiAnalysis && S.aiAnalysis.sessionId === session.id) {
        let r = S.aiAnalysis.result
        out.push('<div class="rt-callout" style="margin-top:12px"><b>AI 建议（不自动改库）</b><br>' + esc(r.summary || '未给出总结') + '<br><b>陷阱候选：</b>' + esc(trapName(r.trap)) + '<br><b>下一动作：</b>' + esc(r.nextAction || '未提供') + (r.rejectedEvidence ? '<br><b>已拒绝 ' + r.rejectedEvidence + ' 条不在原文中的伪证据。</b>' : '') + (r.evidence.length ? '<br><b>可核对 quote：</b>' + r.evidence.map(function (e) { return '<br>P' + (e.paragraph + 1) + ' “' + esc(e.quote) + '”' }).join('') : '') + '</div>')
      }
      if (active.questionIndex < article.questions.length - 1) out.push('<div style="margin-top:14px">' + btn('下一题', 'next-question', 'primary') + '</div>')
      else out.push('<div class="rt-callout" style="margin-top:14px"><b>本篇作答完成。</b>保存本次陷阱与复盘后，可去总览查看校准趋势。</div>' + btn('查看术后总览', 'finish', 'gold'))
    }
    out.push('</aside></div>')
    return out.join('')
  }

  function reviewHTML(db, S) {
    let sessions = db.sessions.slice().reverse(), a = analytics(db)
    let out = ['<div class="rt-callout"><b>如何读校准差：</b>置信度 90% 却答错记 +90，置信度 20% 却答对记 −20。它是自我判断偏差的线索，不是能力总分；少于 5 次时只看个案。</div>']
    if (!sessions.length) return out.join('') + empty('还没有作答档案', '先完成一篇证据先行作答。', btn('去手术台', 'go-theatre', 'primary'))
    out.push('<div class="rt-grid rt-cols-3"><section class="rt-card"><div class="rt-card-title">复盘完成度</div><div class="rt-num">' + (a.reviewRate == null ? '—' : a.reviewRate + '%') + '</div><p class="rt-note">' + a.reviewed + ' / ' + a.attempts + ' 次已经保存陷阱或反思。</p></section><section class="rt-card"><div class="rt-card-title">高置信错题</div><div class="rt-num">' + a.overconfidence + '</div><p class="rt-note">置信 ≥80% 但答错，优先检查证据是否答非所问。</p></section><section class="rt-card"><div class="rt-card-title">导出可携带档案</div><p class="rt-note">报告保留原文定位、选项、置信度与陷阱，不只留一个正确率。</p>' + btn('导出 Markdown 报告', 'export-md') + '</section></div><section class="rt-section-gap">')
    sessions.slice(0, 100).forEach(function (s) {
      let article = articleOf(db, s.articleId), q = questionOf(article, s.questionId)
      out.push('<article class="rt-session"><div class="rt-session-head"><div><div class="rt-kicker">' + new Date(s.createdAt).toLocaleString() + '</div><div class="rt-session-title">' + esc(article ? article.title : '已删文章') + '</div><div class="rt-note">' + esc(q ? q.prompt : '原题已删除') + '</div></div><span class="rt-tag ' + (s.correct ? 'accent' : 'gold') + '">' + (s.correct ? '正确' : '错误') + '</span></div><div class="rt-session-meta"><span class="rt-tag">作答 ' + esc(s.answer) + '</span><span class="rt-tag">置信 ' + s.confidence + '%</span><span class="rt-tag">校准差 ' + (s.calibrationGap > 0 ? '+' : '') + s.calibrationGap + '</span><span class="rt-tag">证据 ' + (s.evidenceHit == null ? '不判定' : s.evidenceHit ? '命中' : '未中') + '</span><span class="rt-tag">' + s.seconds + ' 秒</span></div>')
      s.evidence.forEach(function (e) { out.push('<blockquote>P' + (e.paragraph + 1) + ' · “' + esc(e.quote) + '”</blockquote>') })
      out.push('<div class="rt-note">陷阱：' + esc(trapName(s.trap)) + '</div>' + (s.reflection ? '<div class="rt-reflection">' + esc(s.reflection) + '</div>' : '<p class="rt-note">尚未写复盘。</p>') + (q ? btn('重练此篇', 'start', '', s.articleId) : '') + ' ' + btn('删除此记录', 'delete-session', 'danger', s.id) + '</article>')
    })
    out.push('</section>')
    return out.join('')
  }

  function dataHTML(db) {
    return '<div class="rt-grid rt-cols-2"><section class="rt-card"><div class="rt-card-title">完整备份 <small>文章 + 题目 + 作答 + 复盘</small></div><p class="rt-note">JSON 合并按文章 id、作答 id 与幂等 token 去重；整档恢复前会自动留一次撤销快照。CSV 不承载证据偏移，因此这里使用完整 JSON 回环。</p><div class="rt-actions">' + btn('导出完整 JSON', 'export-json', 'primary') + btn('合并 JSON', 'restore-json') + btn('整档恢复', 'replace-json', 'danger') + btn('导出复盘 Markdown', 'export-md') + btn('撤销删除/覆盖', 'undo') + '</div><input class="rt-hidden" type="file" data-rt-file accept=".json,application/json"></section><section class="rt-card"><div class="rt-card-title">数据边界</div><div class="rt-callout">文章与答案保存在当前站点的插件数据中；原创示范与录入真题明确分开。AI 只能拿到你主动点击分析时的当前文章、题目和本次作答。</div><p class="rt-note">已存 ' + db.articles.length + ' / ' + MAX_ARTICLES + ' 篇文章，' + db.sessions.length + ' / ' + MAX_SESSIONS + ' 次作答。超过作答上限时保留最近记录，建议先导出备份。</p></section></div><section class="rt-card rt-section-gap"><div class="rt-card-title">文章清单 <small>最后修改时间</small></div><div class="rt-table-wrap"><table class="rt-table"><thead><tr><th>标题</th><th>来源</th><th>性质</th><th>段落 / 题数</th><th>修改</th></tr></thead><tbody>' + db.articles.map(function (a) { return '<tr><td>' + esc(a.title) + '</td><td>' + esc(a.source) + '</td><td>' + (a.kind === 'original' ? '原创示范' : a.kind === 'exam' ? '真题录入' : '练习材料') + '</td><td>' + a.paragraphs.length + ' / ' + a.questions.length + '</td><td>' + new Date(a.updatedAt).toLocaleString() + '</td></tr>' }).join('') + '</tbody></table></div></section>'
  }

  function articleModal(S) {
    let a = S.draft || {}
    return '<div class="rt-modal"><section class="rt-dialog" role="dialog" aria-modal="true"><div class="rt-dialog-head"><div class="rt-dialog-title">' + (a.id ? '编辑文章' : '录入文章') + '</div><button class="rt-close" data-rt-act="close-modal">×</button></div><div class="rt-callout">请如实填来源与材料性质。选择“真题录入”不会替你验证来源，需在来源说明中写清试卷与年份。</div><div class="rt-field"><label>标题 *</label><input class="rt-input" data-f="title" value="' + esc(a.title || '') + '"></div><div class="rt-field"><label>原文 *（空行分段，每段会在手术台获得 P1…编号）</label><textarea class="rt-textarea" rows="12" data-f="body" placeholder="Paste the complete passage here.">' + esc(arr(a.paragraphs).join('\n\n') || a.body || '') + '</textarea></div><div class="rt-form-grid thirds"><div class="rt-field"><label>材料性质</label><select class="rt-select" style="width:100%" data-f="kind"><option value="practice"' + (a.kind === 'practice' ? ' selected' : '') + '>练习材料</option><option value="original"' + (a.kind === 'original' ? ' selected' : '') + '>原创示范</option><option value="exam"' + (a.kind === 'exam' ? ' selected' : '') + '>真题录入</option></select></div><div class="rt-field"><label>主题</label><select class="rt-select" style="width:100%" data-f="topic">' + topicOptions(a.topic) + '</select></div><div class="rt-field"><label>难度 1–5</label><input class="rt-input" type="number" min="1" max="5" data-f="difficulty" value="' + int(a.difficulty, 1, 5, 3) + '"></div></div><div class="rt-form-grid"><div class="rt-field"><label>来源说明 *</label><input class="rt-input" data-f="source" value="' + esc(a.source || '') + '" placeholder="如：某书第几页 / 原创"></div><div class="rt-field"><label>考试年份（未知留空）</label><input class="rt-input" type="number" min="0" max="2100" data-f="year" value="' + (a.year || '') + '"></div></div><div class="rt-field"><label>来源 URL（可空，仅 http/https）</label><input class="rt-input" type="url" data-f="sourceUrl" value="' + esc(a.sourceUrl || '') + '"></div><div class="rt-field"><label>备课备注</label><textarea class="rt-textarea" data-f="notes">' + esc(a.notes || '') + '</textarea></div><div class="rt-dialog-actions">' + btn('取消', 'close-modal') + btn('保存文章', 'save-article', 'primary') + '</div></section></div>'
  }

  function questionModal(db, S) {
    let d = S.draft || {}, article = articleOf(db, d.articleId), q = d.question || {}
    if (!article) return ''
    let options = q.options || [{ id: 'A', text: '', trap: 'none' }, { id: 'B', text: '', trap: 'none' }, { id: 'C', text: '', trap: 'none' }, { id: 'D', text: '', trap: 'none' }]
    return '<div class="rt-modal"><section class="rt-dialog" role="dialog" aria-modal="true"><div class="rt-dialog-head"><div><div class="rt-dialog-title">题目管理 · ' + esc(article.title) + '</div><div class="rt-note">标准证据每行一条，必须逐字摘自某一个原文段落。</div></div><button class="rt-close" data-rt-act="close-modal">×</button></div><div class="rt-form-grid"><div class="rt-field"><label>选择要编辑的题目</label><select class="rt-select" style="width:100%" data-rt-question-select><option value="">＋ 新建题目</option>' + article.questions.map(function (item) { return '<option value="' + esc(item.id) + '"' + (item.id === q.id ? ' selected' : '') + '>' + esc(clip(item.prompt, 70)) + '</option>' }).join('') + '</select></div><div class="rt-field"><label>题型</label><select class="rt-select" style="width:100%" data-f="type">' + typeOptions(q.type) + '</select></div></div><div class="rt-field"><label>题干 *</label><textarea class="rt-textarea" data-f="prompt">' + esc(q.prompt || '') + '</textarea></div><div class="rt-field"><label>选项与干扰项陷阱（2–6 项）</label><div data-rt-options>' + options.map(function (o, i) { return '<div class="rt-option-editor" data-rt-option-row><b>' + String.fromCharCode(65 + i) + '</b><input class="rt-input" data-option-text value="' + esc(o.text || '') + '" placeholder="选项内容"><select class="rt-select" data-option-trap>' + trapOptions(o.trap) + '</select></div>' }).join('') + '</div><div style="margin-top:8px">' + btn('＋ 添加选项', 'add-option') + ' ' + btn('－ 减少选项', 'remove-option') + '</div></div><div class="rt-form-grid"><div class="rt-field"><label>正确答案</label><select class="rt-select" style="width:100%" data-f="answer">' + options.map(function (o, i) { let letter = String.fromCharCode(65 + i); return '<option value="' + letter + '"' + (q.answer === letter ? ' selected' : '') + '>' + letter + '</option>' }).join('') + '</select></div><div class="rt-field"><label>操作</label>' + btn('保存题目', 'save-question', 'primary', q.id || '') + ' ' + (q.id ? btn('删除此题', 'delete-question', 'danger', q.id) : '') + '</div></div><div class="rt-field"><label>标准证据 quote *（一行一段，不可跨段拼接）</label><textarea class="rt-textarea" rows="5" data-f="evidence" placeholder="Each line must be a verbatim quote from the passage.">' + esc(arr(q.evidence).map(function (e) { return e.quote }).join('\n')) + '</textarea></div><div class="rt-field"><label>解析</label><textarea class="rt-textarea" data-f="explanation" placeholder="哪几个词支持正确项？干扰项具体错在哪？">' + esc(q.explanation || '') + '</textarea></div><div class="rt-dialog-actions">' + btn('完成', 'close-modal', 'primary') + '</div></section></div>'
  }

  function render(root, ctx, S, active) {
    let db = dbGet(ctx), content = ''
    if (S.view === 'overview') content = overviewHTML(db)
    else if (S.view === 'library') content = libraryHTML(db, S)
    else if (S.view === 'theatre') content = theatreHTML(db, ctx, S, active)
    else if (S.view === 'review') content = reviewHTML(db, S)
    else content = dataHTML(db)
    let resume = active && S.view !== 'theatre' ? btn('继续上次作答', 'go-theatre', 'gold') : ''
    root.innerHTML = '<div class="rt-root"><div class="rt-shell"><header class="rt-hero"><div class="rt-kicker">READING THEATRE · EVIDENCE / CALIBRATION / REVIEW</div><h1 class="rt-title">英语阅读手术室</h1><p class="rt-sub">不只问“选对了吗”，还要问“你凭什么选”。采集逐字证据、作答前置信度与干扰项陷阱，把一次阅读结果变成下一次可执行的修正。</p><div class="rt-actions">' + btn('继续/开始作答', 'go-theatre', 'primary') + btn('文章库', 'go-library') + resume + '</div></header><nav class="rt-nav">' + VIEWS.map(function (v) { return '<button data-rt-view="' + v[0] + '" class="' + (S.view === v[0] ? 'on' : '') + '">' + v[1] + '</button>' }).join('') + '</nav><main class="rt-body">' + content + '<footer class="rt-foot"><span>v' + VERSION + ' · 无 AI 也能完整使用</span><span>证据必须逐字定位 · 原创示范不冒充真题</span></footer></main></div></div>' + (S.modal === 'article' ? articleModal(S) : S.modal === 'questions' ? questionModal(db, S) : '') + (S.message ? '<div class="rt-toast" role="status">' + esc(S.message) + '</div>' : '')
  }

  /* overview 只需要当前选文；避免把整套 UI 状态塞进所有纯 HTML 函数。 */
  let SafeState = { articleId: '' }

  function formData(root) { let data = {}; root.querySelectorAll('[data-f]').forEach(function (el) { data[el.getAttribute('data-f')] = el.value }); return data }

  function saveArticle(ctx, root, S) {
    let data = formData(root), old = S.draft && S.draft.id ? S.draft : null
    if (!flat(data.title) || !flat(data.body)) throw new Error('标题与原文不能为空')
    let normalized = normalizeArticle(Object.assign({}, old || {}, data, {
      id: old ? old.id : uid('article'), createdAt: old ? old.createdAt : Date.now(), updatedAt: Date.now(),
      questions: old ? old.questions : [], starred: old ? old.starred : false
    }))
    if (!normalized) throw new Error('原文太短，无法建立文章')
    if (old && normalized.paragraphs.join('\n') !== old.paragraphs.join('\n')) {
      let invalid = []
      normalized.questions.forEach(function (q) {
        let expected = (old.questions.find(function (x) { return x.id === q.id }) || {}).evidence || []
        let valid = normalizeEvidence(normalized, expected)
        if (valid.length !== expected.length) invalid.push(q.prompt)
        q.evidence = valid
      })
      if (invalid.length) throw new Error('原文修改导致 ' + invalid.length + ' 道题的标准证据失效；请恢复原句或到题目管理中重新标注。')
    }
    let db = dbGet(ctx)
    if (old) { let index = db.articles.findIndex(function (a) { return a.id === old.id }); db.articles[index] = normalized }
    else { if (db.articles.length >= MAX_ARTICLES) throw new Error('文章已达上限，请先备份并整理'); db.articles.unshift(normalized) }
    dbSave(ctx, db); S.articleId = normalized.id; S.modal = ''; S.draft = null
    return normalized
  }

  function draftQuestion(draft) {
    return {
      id: draft.question && draft.question.id || '', type: draft.type || 'detail', prompt: draft.prompt || '',
      options: arr(draft.options).map(function (o, i) { return { id: String.fromCharCode(65 + i), text: o.text || '', trap: o.trap || 'none' } }),
      answer: draft.answer || 'A', evidence: arr(draft.evidence), explanation: draft.explanation || ''
    }
  }

  function readQuestionDraft(root, S) {
    let data = formData(root), options = []
    root.querySelectorAll('[data-rt-option-row]').forEach(function (row, i) {
      options.push({ id: String.fromCharCode(65 + i), text: row.querySelector('[data-option-text]').value, trap: row.querySelector('[data-option-trap]').value })
    })
    let old = S.draft.question || {}
    return { id: old.id || '', type: data.type, prompt: data.prompt, options: options, answer: data.answer, evidence: String(data.evidence || '').split(/\n+/).map(flat).filter(Boolean), explanation: data.explanation }
  }

  function saveQuestion(ctx, root, S) {
    let db = dbGet(ctx), article = articleOf(db, S.draft.articleId)
    if (!article) throw new Error('文章不存在')
    let draft = readQuestionDraft(root, S)
    if (!flat(draft.prompt) || draft.options.filter(function (o) { return flat(o.text) }).length < 2) throw new Error('题干和至少两个选项不能为空')
    let q = normalizeQuestion(article, draft)
    if (!q) throw new Error('题目格式不完整')
    if (!q.evidence.length) throw new Error('至少添加一条能逐字定位的标准证据')
    if (draft.evidence.length !== q.evidence.length) throw new Error('有证据未在原文中逐字命中，或存在重复 quote；请逐行核对')
    let index = article.questions.findIndex(function (item) { return item.id === q.id })
    if (index >= 0) { q.createdAt = article.questions[index].createdAt; article.questions[index] = q }
    else { if (article.questions.length >= 30) throw new Error('每篇文章最多 30 题'); q.id = uid('question'); article.questions.push(q) }
    article.updatedAt = Date.now(); dbSave(ctx, db)
    S.draft.question = q
    return q
  }

  function mount(el, ctx) {
    let S = initialState(ctx), destroyed = false, timer = 0, ticker = 0
    let active = activeOf(ctx)
    if (!active && S.articleId) { /* 不自动开题：保留用户选择，但不制造未经点击的计时。 */ }
    SafeState = S
    let fontScale = 100
    try { fontScale = int(ctx.config('fontScale'), 90, 125, 100) } catch (e) { }
    ctx.css.add(css() + '\n.rt-root{font-size:' + fontScale + '%}', NS + 'skin')
    function saveActive() { if (active) keep(ctx, ACTIVE_KEY, active); else keep(ctx, ACTIVE_KEY, null) }
    function draw() { if (!destroyed) { SafeState = S; render(el, ctx, S, active); updateTimer() } }
    function flash(message) {
      S.message = message; draw(); clearTimeout(timer)
      timer = setTimeout(function () { S.message = ''; draw() }, 2800)
    }
    function goto(view) { S.view = view; S.modal = ''; S.aiAnalysis = null; keepState(ctx, S); draw() }
    function start(id) {
      active = startOperation(ctx, id); S.articleId = id; S.view = 'theatre'; S.resultId = ''; S.aiAnalysis = null
      keepState(ctx, S); draw()
    }
    function current() {
      let db = dbGet(ctx), article = active && articleOf(db, active.articleId)
      return { db: db, article: article, question: article && article.questions[active.questionIndex] }
    }
    function updateTimer() {
      let node = el.querySelector('[data-rt-timer]')
      if (!node || !active) return
      let seconds = secondsSince(active.questionStartedAt)
      node.textContent = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
    }
    function selectText(article, paragraph) {
      let selection = window.getSelection && window.getSelection()
      if (!selection || selection.isCollapsed || !selection.toString().trim()) throw new Error('请先在原文里划选一段连续文字')
      let root = el.querySelector('[data-rt-paragraph="' + paragraph + '"] [data-rt-text]')
      if (!root || !selection.rangeCount) throw new Error('划选范围不在当前段落')
      let range = selection.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) throw new Error('一次证据只能来自同一个段落，不能跨段拼接')
      let fullRange = document.createRange(); fullRange.selectNodeContents(root)
      let prefix = fullRange.cloneRange(); prefix.setEnd(range.startContainer, range.startOffset)
      let start = prefix.toString().length, quote = range.toString()
      /* highlight 的 mark 不改变 textContent，因此位置仍对应原段落；首尾空白不属于 quote。 */
      let leftTrim = quote.length - quote.trimStart().length, rightTrim = quote.trim().length
      start += leftTrim; quote = quote.trim()
      if (quote.length < 3 || rightTrim < 3) throw new Error('证据太短，请划选完整短语或句子')
      let located = locateQuote(article, quote)
      if (!located || located.paragraph !== paragraph || located.start !== start) throw new Error('无法精确定位这段划选，请改为采用整段证据')
      return located
    }
    function submit() {
      if (!active || active.submitted) return
      let cur = current(), evidence = normalizeEvidence(cur.article, active.evidence)
      let result = settleAttempt(cur.db, {
        articleId: cur.article.id, questionId: cur.question.id, answer: active.answer, confidence: active.confidence,
        evidence: evidence, seconds: secondsSince(active.questionStartedAt), readingSeconds: active.questionIndex === 0 ? secondsSince(active.startedAt) : 0,
        attemptId: active.attemptId
      })
      dbSave(ctx, cur.db)
      active.submitted = true; active.sessionId = result.session.id; active.evidence = evidence
      saveActive(); S.resultId = result.session.id; S.aiAnalysis = null
      draw()
    }
    function onClick(ev) {
      let target = ev.target
      let view = target.closest && target.closest('[data-rt-view]')
      if (view) { goto(view.getAttribute('data-rt-view')); return }
      let answer = target.closest && target.closest('[data-rt-answer]')
      if (answer && active && !active.submitted) { active.answer = answer.getAttribute('data-rt-answer'); saveActive(); draw(); return }
      let b = target.closest && target.closest('[data-rt-act]')
      if (!b) { if (S.modal && target.classList && target.classList.contains('rt-modal')) { S.modal = ''; draw() }; return }
      let action = b.getAttribute('data-rt-act'), id = b.getAttribute('data-id')
      try {
        if (action === 'go-library') goto('library')
        else if (action === 'go-theatre') goto('theatre')
        else if (action === 'start') start(id || S.articleId)
        else if (action === 'abandon') { ctx.api.confirm('清除当前作答进度？', '已结算的作答不会删除；尚未锁定的选项与证据会被清空。', function () { active = null; saveActive(); draw() }) }
        else if (action === 'new-article') { S.modal = 'article'; S.draft = { kind: 'practice', topic: '其他', difficulty: 3 }; draw() }
        else if (action === 'edit-article') { let a = articleOf(dbGet(ctx), id); S.modal = 'article'; S.draft = clone(a); draw() }
        else if (action === 'close-modal') { S.modal = ''; S.draft = null; draw() }
        else if (action === 'save-article') { saveArticle(ctx, el, S); keepState(ctx, S); flash('文章已保存，请继续维护题目') }
        else if (action === 'star-article') { let db = dbGet(ctx), a = articleOf(db, id); a.starred = !a.starred; a.updatedAt = Date.now(); dbSave(ctx, db); draw() }
        else if (action === 'delete-article') {
          ctx.api.confirm('删除文章及其全部题目？', '历史作答会保留为“已删文章”档案，原文和题目会删除；可在数据页撤销一次。', function () { let db = dbGet(ctx); keep(ctx, UNDO_KEY, JSON.stringify(db)); db.articles = db.articles.filter(function (a) { return a.id !== id }); dbSave(ctx, db); if (active && active.articleId === id) { active = null; saveActive() }; flash('文章已删除，可撤销一次') })
        }
        else if (action === 'edit-questions') { let a = articleOf(dbGet(ctx), id); S.modal = 'questions'; S.draft = { articleId: id, question: a.questions[0] ? clone(a.questions[0]) : null }; draw() }
        else if (action === 'add-option' || action === 'remove-option') {
          let draft = readQuestionDraft(el, S)
          if (action === 'add-option' && draft.options.length < 6) draft.options.push({ id: '', text: '', trap: 'none' })
          if (action === 'remove-option' && draft.options.length > 2) { draft.options.pop(); if (draft.answer === String.fromCharCode(65 + draft.options.length)) draft.answer = 'A' }
          S.draft.question = draftQuestion(draft); draw()
        }
        else if (action === 'save-question') { saveQuestion(ctx, el, S); flash('题目与标准证据已保存') }
        else if (action === 'delete-question') { ctx.api.confirm('删除这道题？', '历史作答仍保留，但不再显示原题干；此操作可在数据页撤销一次。', function () { let db = dbGet(ctx), a = articleOf(db, S.draft.articleId); keep(ctx, UNDO_KEY, JSON.stringify(db)); a.questions = a.questions.filter(function (q) { return q.id !== id }); dbSave(ctx, db); S.draft.question = null; flash('题目已删除，可撤销一次') }) }
        else if (action === 'clear-filter') { S.query = ''; S.topic = ''; keepState(ctx, S); draw() }
        else if (action === 'select-paragraph') { let cur = current(), p = int(id, 0, cur.article.paragraphs.length - 1, 0); active.evidence.push(locateQuote(cur.article, cur.article.paragraphs[p])); active.evidence = normalizeEvidence(cur.article, active.evidence); saveActive(); draw() }
        else if (action === 'select-text') { let cur = current(), located = selectText(cur.article, int(id, 0, cur.article.paragraphs.length - 1, 0)); active.evidence.push(located); active.evidence = normalizeEvidence(cur.article, active.evidence); saveActive(); draw() }
        else if (action === 'remove-evidence') { let parts = id.split(':'); active.evidence = active.evidence.filter(function (e) { return !(e.paragraph === num(parts[0]) && e.start === num(parts[1])) }); saveActive(); draw() }
        else if (action === 'submit') submit()
        else if (action === 'next-question') { active.questionIndex++; active.answer = ''; active.confidence = 50; active.evidence = []; active.questionStartedAt = Date.now(); active.submitted = false; active.sessionId = ''; active.attemptId = uid('attempt-token'); S.aiAnalysis = null; saveActive(); draw() }
        else if (action === 'finish') { active = null; saveActive(); goto('overview') }
        else if (action === 'save-reflection') { let db = dbGet(ctx), trap = el.querySelector('[data-rt-trap]').value, reflection = el.querySelector('[data-rt-reflection]').value; updateReflection(db, id, trap, reflection); dbSave(ctx, db); flash('陷阱与复盘已保存') }
        else if (action === 'ai-review') {
          if (!ctx.ai.has()) { flash('未配置 AI；本地证据、判定与复盘功能不受影响'); return }
          let cur = current(), session = cur.db.sessions.find(function (s) { return s.id === id }); if (!session) return
          S.busy = true; flash('AI 正在核对原文证据…')
          analyzeAI(ctx, cur.article, cur.question, session).then(function (result) { if (destroyed) return; S.busy = false; S.aiAnalysis = { sessionId: id, result: result }; draw() }).catch(function (e) { if (!destroyed) { S.busy = false; flash('AI 分析失败：' + ((e && e.message) || e)) } })
        }
        else if (action === 'delete-session') { ctx.api.confirm('删除这条作答记录？', '只删除这条统计与复盘，不影响文章；可在数据页撤销一次。', function () { let db = dbGet(ctx); keep(ctx, UNDO_KEY, JSON.stringify(db)); db.sessions = db.sessions.filter(function (s) { return s.id !== id }); dbSave(ctx, db); flash('作答记录已删除，可撤销一次') }) }
        else if (action === 'export-json') { ctx.api.download('阅读手术室_' + dayKey() + '.json', archiveJSON(ctx), 'application/json;charset=utf-8'); flash('完整备份已导出') }
        else if (action === 'export-md') { ctx.api.download('阅读复盘_' + dayKey() + '.md', markdownReport(dbGet(ctx)), 'text/markdown;charset=utf-8'); flash('复盘报告已导出') }
        else if (action === 'restore-json' || action === 'replace-json') { let file = el.querySelector('[data-rt-file]'); file.setAttribute('data-mode', action); file.click() }
        else if (action === 'undo') { undo(ctx); if (active) active = activeOf(ctx); flash('已恢复上一快照') }
      } catch (e) { flash((e && e.message) || String(e)) }
    }
    function onInput(ev) {
      let filter = ev.target && ev.target.getAttribute('data-rt-filter')
      if (filter) {
        S[filter] = ev.target.value; keepState(ctx, S)
        let pos = ev.target.selectionStart; draw()
        let next = el.querySelector('[data-rt-filter="' + filter + '"]')
        if (next && ev.target.tagName === 'INPUT') { next.focus(); try { next.setSelectionRange(pos, pos) } catch (e) { } }
        return
      }
      if (ev.target && ev.target.matches('[data-rt-confidence]') && active) {
        active.confidence = int(ev.target.value, 0, 100, 50); saveActive()
        let output = el.querySelector('[data-rt-confidence-output]'); if (output) output.textContent = active.confidence + '%'
      }
    }
    function onChange(ev) {
      let target = ev.target
      if (target.matches('[data-rt-filter]')) { onInput(ev); return }
      if (target.matches('[data-rt-question-select]')) {
        let draft = readQuestionDraft(el, S), db = dbGet(ctx), article = articleOf(db, S.draft.articleId)
        let next = questionOf(article, target.value)
        S.draft.question = next ? clone(next) : { type: draft.type, prompt: '', options: [{ id: 'A', text: '', trap: 'none' }, { id: 'B', text: '', trap: 'none' }, { id: 'C', text: '', trap: 'none' }, { id: 'D', text: '', trap: 'none' }], answer: 'A', evidence: [], explanation: '' }
        draw(); return
      }
      if (target.matches('[data-rt-file]')) {
        let file = target.files && target.files[0], mode = target.getAttribute('data-mode')
        if (!file) return
        let reader = new FileReader()
        reader.onload = function () {
          try {
            let run = function () { let r = restoreJSON(ctx, String(reader.result), mode === 'replace-json' ? 'replace' : 'merge'); active = activeOf(ctx); flash('恢复完成：新增 ' + r.addedArticles + ' 篇 / ' + r.addedSessions + ' 次作答') }
            if (mode === 'replace-json') ctx.api.confirm('整档恢复阅读档案？', '当前文章与作答会被备份替换；系统先保留一次撤销快照。', run); else run()
          } catch (e) { flash('恢复失败：' + ((e && e.message) || e)) }
          target.value = ''
        }
        reader.onerror = function () { flash('文件读取失败') }
        reader.readAsText(file)
      }
    }
    function onKey(ev) {
      if (ev.key === 'Escape' && S.modal) { S.modal = ''; S.draft = null; draw(); return }
      if (/INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return
      if (S.view === 'theatre' && active && !active.submitted && /^[1-6]$/.test(ev.key)) {
        let cur = current(), option = cur.question.options[num(ev.key) - 1]
        if (option) { active.answer = option.id; saveActive(); draw() }
      }
      if (S.view === 'theatre' && (ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && active && !active.submitted) { ev.preventDefault(); let b = el.querySelector('[data-rt-act="submit"]:not(:disabled)'); if (b) b.click() }
    }
    el.addEventListener('click', onClick)
    el.addEventListener('input', onInput)
    el.addEventListener('change', onChange)
    el.addEventListener('keydown', onKey)
    ticker = setInterval(updateTimer, 1000)
    draw()
    return function () {
      destroyed = true; clearTimeout(timer); clearInterval(ticker)
      el.removeEventListener('click', onClick); el.removeEventListener('input', onInput)
      el.removeEventListener('change', onChange); el.removeEventListener('keydown', onKey)
      try { ctx.css.remove(NS + 'skin') } catch (e) { }
      el.innerHTML = ''
    }
  }

  let api = {
    id: PID, name: '英语阅读手术室', version: VERSION, author: '鸦荔扩展',
    desc: '证据先行的英语阅读闭环：逐字 quote 定位、作答前置信度、答案延迟揭示、陷阱谱系、薄弱段落、WPM 与校准复盘；文章/题目/作答完整离线可用。',
    init: function (ctx) { try { ctx.ai.registerCtx({ ctx: AI_CTX, name: '阅读证据与陷阱分析', def: { think: 'medium', temperature: 0.1, maxTokens: 1500 } }) } catch (e) { } },
    tools: [
      { id: PID, title: '英语阅读手术室', icon: 'bookOpen', mount: mount },
      { id: 'summary', title: '阅读校准概览', ai: {
        desc: '读取阅读作答正确率、证据命中率、校准差、陷阱与薄弱段落统计',
        params: {}, effect: 'read', example: {},
        run: function (_args, ctx) { let a = analytics(dbGet(ctx)); return { summary: { attempts: a.attempts, accuracy: a.accuracy, evidenceRate: a.evidenceRate, calibrationGap: a.calibrationGap, wpm: a.wpm, enoughCalibration: a.enoughCalibration, enoughReading: a.enoughReading }, traps: a.traps, weakestParagraphs: a.weakestParagraphs, caution: '小样本只看个案，不把统计当能力总分' } }
      } },
      { id: 'get_article', title: '读取文章与题目', ai: {
        desc: '按文章 id 读取原文、题目和已公开的标准证据，不读取无关学习数据',
        params: { articleId: { type: 'string', required: true } }, effect: 'read', example: { articleId: DEMO_ID },
        run: function (args, ctx) { let article = articleOf(dbGet(ctx), String(args.articleId || '')); if (!article) return { ok: false, error: '文章不存在' }; return { ok: true, article: article, words: wordCount(article), originalDemo: article.kind === 'original' } }
      } },
      { id: 'record_session', title: '记录证据化作答', ai: {
        desc: '结算一次阅读题；必须给有效选项和原文逐字证据，重复 attemptId 不重复计数',
        params: {
          articleId: { type: 'string', required: true }, questionId: { type: 'string', required: true },
          answer: { type: 'string', required: true }, confidence: { type: 'number', required: true },
          evidence: { type: 'array', required: true }, seconds: { type: 'number', required: true },
          readingSeconds: { type: 'number' }, attemptId: { type: 'string' }
        }, effect: 'write', timeoutMs: 10000,
        example: { articleId: DEMO_ID, questionId: 'demo-q1', answer: 'B', confidence: 80, evidence: ['Its purpose is narrower: to make the next step visible enough that the mind need not repeatedly rehearse it.'], seconds: 65, readingSeconds: 90, attemptId: '一次作答唯一 id' },
        run: function (args, ctx) {
          let db = dbGet(ctx), r = settleAttempt(db, args); if (!r.duplicate) dbSave(ctx, db)
          return { ok: true, duplicate: r.duplicate, correct: r.session.correct, evidenceHit: r.session.evidenceHit, calibrationGap: r.session.calibrationGap, session: r.session }
        }
      } }
    ],
    skills: [{
      trigger: '英语阅读复盘', title: '证据先行与置信度校准',
      uses: ['app.plugin.reading_theatre.summary', 'app.plugin.reading_theatre.get_article', 'app.plugin.reading_theatre.record_session'],
      prompt: '用户问阅读为什么错时，先读校准概览；分析具体文章必须读取原文与题目，要求用户给出作答时依据的逐字证据。不得创造原文 quote，不得只看答案讲结果。记录作答是写操作，先确认文章、题目、选项、置信度、证据和用时；重复 attemptId 不重复计数。'
    }],
    queries: [
      { key: 'rt-summary', label: '阅读校准概览', run: function (ctx) { return analytics(dbGet(ctx)) } },
      { key: 'rt-recent', label: '最近阅读作答', run: function (ctx) { return dbGet(ctx).sessions.slice(-10).reverse().map(function (s) { return { articleId: s.articleId, questionId: s.questionId, correct: s.correct, confidence: s.confidence, calibrationGap: s.calibrationGap, evidenceHit: s.evidenceHit, trap: s.trap, reflection: s.reflection } }) } }
    ],
    services: {
      analytics: function (ctx) { return analytics(dbGet(ctx)) },
      locate: function (ctx, articleId, quote) { let a = articleOf(dbGet(ctx), articleId); return a ? locateQuote(a, quote) : null },
      report: function (ctx) { return markdownReport(dbGet(ctx)) }
    },
    config: [{ key: 'fontScale', label: '界面字号（%）', type: 'number', default: 100 }]
  }

  if (typeof window !== 'undefined' && window.__YALI_EXT_DEBUG__) {
    window.__readingTheatreInternals = {
      VERSION: VERSION, blankDb: blankDb, dbNormalize: dbNormalize, dbGet: dbGet, dbSave: dbSave,
      normalizeArticle: normalizeArticle, normalizeQuestion: normalizeQuestion, normalizeSession: normalizeSession,
      locateQuote: locateQuote, normalizeEvidence: normalizeEvidence, evidenceHit: evidenceHit,
      settleAttempt: settleAttempt, updateReflection: updateReflection, analytics: analytics,
      archiveJSON: archiveJSON, restoreJSON: restoreJSON, undo: undo, markdownReport: markdownReport,
      wordCount: wordCount, startOperation: startOperation, activeOf: activeOf, demoArticle: demoArticle
    }
  }

  PluginBus.register(api)
})()
