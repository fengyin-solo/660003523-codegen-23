# SQL 查询可视化与执行计划分析器
Monaco Editor SQL编辑 · 语法树Canvas渲染 · ER图 · 查询复杂度评分

## 功能

- SQL 语法解析与执行计划树渲染
- 涉及表与关联关系 ER 图（Canvas）
- 查询复杂度评分与优化建议
- **异常语句诊断模式**：输入不完整或明显有误的 SQL 时，实时给出定位提示（行/列）与修正方向
  - 词法检查：未闭合的字符串 / 块注释、括号配对
  - 结构检查：语句中断（悬挂关键字/运算符）、缺少 FROM / 列、子句前多余逗号、JOIN 缺少 ON
  - 拼写纠错：疑似关键字拼写错误（如 `SELEC` → `SELECT`）、表名 / 列名与 Schema 比对并给出最近似建议
  - 常见误用：`= NULL` 比较、HAVING 缺少 GROUP BY 等
  - 点击诊断项可在编辑器中自动定位并选中出错片段

## 运行

```bash
cd frontend
npm install
npm run dev    # 开发
npm run build  # 类型检查 + 构建
```
