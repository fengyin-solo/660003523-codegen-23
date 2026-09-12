import type { SQLTable } from './sql'

export interface Diagnostic {
  severity: 'error' | 'warning'
  message: string
  fix: string
  start: number
  length: number
  line: number
  column: number
}

const KEYWORDS = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'WITH', 'EXPLAIN',
  'FROM', 'WHERE', 'GROUP', 'ORDER', 'BY', 'HAVING', 'LIMIT', 'OFFSET',
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'AS',
  'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'LIKE', 'BETWEEN', 'ASC', 'DESC',
  'DISTINCT', 'UNION', 'ALL', 'INTO', 'VALUES', 'SET', 'TABLE',
]

const STARTERS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'WITH', 'EXPLAIN']

// 参与拼写纠错的关键字（短关键字如 ON/IN 容易误判，不参与）
const TYPO_CANDIDATES = [
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET',
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE',
  'VALUES', 'UNION', 'DISTINCT', 'BETWEEN', 'ASC', 'DESC',
]

function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length
  if (Math.abs(m - n) > 2) return 3
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return dp[n]
}

function closestOf(word: string, candidates: string[], maxDist: number): string | null {
  let best: string | null = null
  let bestD = Infinity
  for (const c of candidates) {
    const d = editDistance(word.toUpperCase(), c.toUpperCase())
    if (d <= maxDist && d < bestD) { best = c; bestD = d }
  }
  return best
}

function closestKeyword(word: string): string | null {
  if (word.length < 3) return null
  let best: string | null = null
  let bestD = Infinity
  for (const kw of TYPO_CANDIDATES) {
    const d = editDistance(word.toUpperCase(), kw)
    const threshold = kw.length >= 4 ? 2 : 1
    if (d <= threshold && d < bestD) { best = kw; bestD = d }
  }
  return best
}

function lineCol(sql: string, index: number): { line: number; column: number } {
  let line = 1, column = 1
  for (let k = 0; k < index && k < sql.length; k++) {
    if (sql[k] === '\n') { line++; column = 1 } else column++
  }
  return { line, column }
}

/**
 * 异常语句诊断：对不完整或明显有误的 SQL 给出定位（行/列）与修正方向。
 * 即使语句无法解析，也会尽力返回诊断结果。
 */
export function diagnoseSQL(sql: string, schema: SQLTable[]): Diagnostic[] {
  const diags: Diagnostic[] = []
  const push = (severity: Diagnostic['severity'], start: number, length: number, message: string, fix: string) => {
    const { line, column } = lineCol(sql, start)
    diags.push({ severity, start, length, line, column, message, fix })
  }

  // ── 1. 词法扫描：字符串 / 注释 / 括号配对，同时生成掩码文本
  //      （字符串内容替换为 0 占位、注释置空，均保留换行，避免误判串内内容）──
  const chars = sql.split('')
  const maskChars = sql.split('')
  const blank = (from: number, to: number, fill = ' ') => {
    for (let k = from; k < to && k < maskChars.length; k++) {
      if (maskChars[k] !== '\n') maskChars[k] = fill
    }
  }
  const parenStack: number[] = []
  let hasUnterminatedString = false
  let i = 0
  while (i < chars.length) {
    const c = chars[i]
    if (c === "'" || c === '"' || c === '`') {
      const quote = c
      const start = i
      i++
      let closed = false
      while (i < chars.length) {
        if (chars[i] === '\\' && quote !== '`') { i += 2; continue }
        if (chars[i] === quote) {
          if (quote === "'" && chars[i + 1] === "'") { i += 2; continue }
          closed = true
          i++
          break
        }
        i++
      }
      if (!closed) {
        hasUnterminatedString = true
        push('error', start, 1, `字符串未闭合：此处开始的 ${quote} 缺少对应的结束引号`, '补全结束引号；若字符串内需要引号本身，请写成两个连续单引号（\'\'）')
      }
      blank(start, i, '0')
    } else if (c === '-' && chars[i + 1] === '-') {
      const start = i
      while (i < chars.length && chars[i] !== '\n') i++
      blank(start, i)
    } else if (c === '/' && chars[i + 1] === '*') {
      const start = i
      i += 2
      let closed = false
      while (i < chars.length) {
        if (chars[i] === '*' && chars[i + 1] === '/') { i += 2; closed = true; break }
        i++
      }
      if (!closed) push('error', start, 2, '块注释未闭合（缺少 */）', '补全注释结束符 */，或删除该注释')
      blank(start, i)
    } else if (c === '(') {
      parenStack.push(i)
      i++
    } else if (c === ')') {
      if (!parenStack.length) push('error', i, 1, '多余的右括号 )', '删除该括号，或检查前面是否缺少对应的左括号 (')
      else parenStack.pop()
      i++
    } else {
      i++
    }
  }
  for (const open of parenStack) {
    push('error', open, 1, '左括号 ( 未闭合', '在子查询 / 函数调用 / IN 列表的结尾补全右括号 )')
  }

  const masked = maskChars.join('')
  const trimmed = masked.trim()
  if (!trimmed) {
    push('warning', 0, Math.max(sql.length, 1), 'SQL 语句为空', '输入一条完整的 SQL 语句，例如 SELECT id, username FROM users LIMIT 100;')
    return diags
  }

  // ── 2. 语句起始关键字 ──
  const firstIdx = masked.search(/\S/)
  const firstToken = trimmed.match(/^[a-zA-Z_]\w*/)?.[0] ?? ''
  if (!firstToken || !STARTERS.includes(firstToken.toUpperCase())) {
    const sug = firstToken ? closestKeyword(firstToken) : null
    push('error', firstIdx, Math.max(firstToken.length, 1),
      sug ? `无法识别的语句开头 “${firstToken}”，是否为 “${sug}”？` : `无法识别的语句开头 “${firstToken || trimmed[0]}”`,
      sug ? `将 “${firstToken}” 改为 “${sug}”` : '以 SELECT / INSERT / UPDATE / DELETE 等关键字开头')
  }

  // ── 3. 收集别名与 Schema 名称，用于后续检查 ──
  const aliasMap = new Map<string, string>()
  for (const m of masked.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_]\w*)(?:\s+(?:AS\s+)?([a-zA-Z_]\w*))?/gi)) {
    const t = m[1].toLowerCase()
    aliasMap.set(t, t)
    if (m[2] && !KEYWORDS.includes(m[2].toUpperCase())) aliasMap.set(m[2].toLowerCase(), t)
  }
  const schemaNames = new Set(schema.flatMap(t => [t.name, ...t.columns.map(c => c.name)]).map(s => s.toLowerCase()))

  // ── 4. 关键字拼写检查（排除表名 / 列名 / 别名 / 点号两侧）──
  for (const m of masked.matchAll(/[a-zA-Z_]\w*/g)) {
    const tok = m[0]
    const idx = m.index as number
    if (idx === firstIdx) continue
    if (KEYWORDS.includes(tok.toUpperCase())) continue
    if (schemaNames.has(tok.toLowerCase()) || aliasMap.has(tok.toLowerCase())) continue
    if (masked[idx - 1] === '.' || masked[idx + tok.length] === '.') continue
    const sug = closestKeyword(tok)
    if (sug) push('warning', idx, tok.length, `疑似关键字拼写错误 “${tok}”`, `是否想写 “${sug}”？`)
  }

  // ── 5. 语句戛然而止（末尾悬挂关键字 / 运算符 / 逗号）──
  if (!hasUnterminatedString) {
    const dangle = masked.match(/\b(SELECT|FROM|WHERE|AND|OR|ON|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|HAVING|IN|LIKE|SET|VALUES|GROUP\s+BY|ORDER\s+BY)\s*;?\s*$/i)
      ?? masked.match(/[,=<>]\s*;?\s*$/)
    if (dangle) {
      const kw = dangle[0].trim().replace(/;$/, '')
      push('error', dangle.index as number, dangle[0].length,
        `语句在 “${kw}” 处中断，内容不完整`, `补全 “${kw}” 之后缺失的内容（如列名、表名或条件表达式）`)
    }
  }

  // ── 6. SELECT 结构检查 ──
  if (/^\s*SELECT\b/i.test(masked)) {
    if (/\bSELECT\s+(?:DISTINCT\s+)?FROM\b/i.test(masked)) {
      const m = masked.match(/\bSELECT\b/i)
      push('error', m?.index ?? 0, 6, 'SELECT 与 FROM 之间缺少要查询的列', '补充列名（如 id, username），或改用 SELECT *')
    } else if (!/\bFROM\b/i.test(masked)) {
      const tail = masked.trimEnd().length - 1
      push('warning', Math.max(tail, 0), 1, 'SELECT 语句缺少 FROM 子句', '补充 FROM <表名>，例如 FROM users')
    }
  }

  // ── 7. 子句前多余的逗号 ──
  for (const m of masked.matchAll(/,(?=\s*(?:\bFROM\b|\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bHAVING\b|\)))/gi)) {
    push('error', m.index as number, 1, '此处多了一个逗号', '删除该逗号，或在逗号后补充缺失的列 / 条件')
  }

  // ── 8. JOIN 缺少 ON（CROSS JOIN 除外）──
  for (const m of masked.matchAll(/\b((?:LEFT|RIGHT|INNER|OUTER|FULL)\s+)?JOIN\s+([a-zA-Z_]\w*)/gi)) {
    if (/\bCROSS\s*$/i.test(masked.slice(0, m.index as number))) continue
    const rest = masked.slice((m.index as number) + m[0].length)
      .replace(/^\s+(?:AS\s+)?(?!ON\b|WHERE\b|GROUP\b|ORDER\b|LIMIT\b|HAVING\b)[a-zA-Z_]\w*/i, '')
    if (!/^\s*ON\b/i.test(rest)) {
      push('error', m.index as number, m[0].length,
        `JOIN ${m[2]} 缺少 ON 连接条件`, `补充 ON 关联条件，例如 ON ${m[2]}.id = 主表.${m[2]}_id`)
    }
  }

  // ── 9. 表名 / 列名与 Schema 比对 ──
  const tableNames = schema.map(t => t.name)
  const tableNameSet = new Set(tableNames.map(t => t.toLowerCase()))
  for (const m of masked.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_]\w*)/gi)) {
    const name = m[1]
    if (tableNameSet.has(name.toLowerCase())) continue
    const near = closestOf(name, tableNames, 2)
    const start = (m.index as number) + m[0].length - name.length
    push('warning', start, name.length,
      `表 “${name}” 不存在于当前 Schema`,
      near ? `是否为 “${near}”？或在左侧 Schema 面板确认可用表名` : '在左侧 Schema 面板确认可用的表名')
  }
  for (const m of masked.matchAll(/\b([a-zA-Z_]\w*)\.([a-zA-Z_]\w*)\b/g)) {
    const t = aliasMap.get(m[1].toLowerCase())
    const tbl = t ? schema.find(s => s.name.toLowerCase() === t) : undefined
    if (!tbl) continue
    if (tbl.columns.some(c => c.name.toLowerCase() === m[2].toLowerCase())) continue
    const near = closestOf(m[2], tbl.columns.map(c => c.name), 2)
    push('warning', m.index as number, m[0].length,
      `列 “${m[1]}.${m[2]}” 不存在于表 ${tbl.name}`,
      near ? `是否为 “${near}”？` : `表 ${tbl.name} 的可用列：${tbl.columns.map(c => c.name).join(', ')}`)
  }

  // ── 10. 其他常见误用 ──
  const having = masked.match(/\bHAVING\b/i)
  if (having && !/\bGROUP\s+BY\b/i.test(masked)) {
    push('warning', having.index as number, 6, 'HAVING 通常需要配合 GROUP BY 使用', '补充 GROUP BY 子句；若过滤非聚合条件，请改用 WHERE')
  }
  for (const m of masked.matchAll(/(?:=|<>|!=)\s*NULL\b/gi)) {
    push('warning', m.index as number, m[0].length, '与 NULL 直接比较结果恒为 UNKNOWN', '改用 IS NULL 或 IS NOT NULL')
  }

  return diags.sort((a, b) => a.start - b.start || (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))
}
