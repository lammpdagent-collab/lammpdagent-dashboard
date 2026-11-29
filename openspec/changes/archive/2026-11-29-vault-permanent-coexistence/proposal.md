## Why

2026-11-29 Dickson 決定 D2 = **獨立試行**：dashboard 只用 Supabase DB，vault 保持原狀、**一直獨立運作，冇退役期限**。

兩個問題令呢個決定需要一個 spec change：

1. `capture-dual-write` 的「Vault 角色限定為觀察標本」寫住「Vault 只由 capture 的 subagent 寫入，**供 Dickson 觀察至學年尾**」—— 一句有時限的承諾。學年尾之後就同現實相反，而 `openspec validate --strict` 唔會捉到（語法正確、語義過期）。
2. 原 Phase 5 範圍（vault → Supabase 遷移、vault 退役）在 spec 系統內**冇對應 capability** —— 所以「唔做」呢個決定冇任何 spec 痕跡，下次查 Phase 5 會仍然顯示「未做」。

## What Changes

- **MODIFIED** `capture-dual-write` 的「Vault 角色限定為觀察標本」：刪走「至學年尾」時限，改為**無限期並存**（獨立試行，唔設退役日期）
- 同一 requirement 新增 scenario：**vault 唔會退役**（冇退役期限、冇遷移計劃）
- 明確記錄：原 Phase 5 範圍（vault → Supabase 遷移、vault 退役）**作廢，唔會進行**
- **零 runtime 行為改動**：capture 仍然雙寫（Supabase + vault）、briefing／dashboard 仍然唔讀 vault

## Capabilities

### New Capabilities

（無 —— 呢個 change 唔引入新 capability）

### Modified Capabilities

- `capture-dual-write`: 「Vault 角色限定為觀察標本」—— 時限措辭改為無限期，並新增「vault 唔會退役」scenario

## Impact

- **改**：`openspec/specs/capture-dual-write/spec.md`（經 `openspec archive`）
- **唔改**：`src/**`、`briefing/**`、`supabase/migrations/**`、`n8n/workflows/**`、`cron/jobs.json`、`SOUL.md`、任何 `SKILL.md`
- **文件對齊**：`PROJECT.md`（Phase 5 狀態由「待遷移」改為「已改寫：獨立試行，無限期」）、`Phase 5 決策記錄.md`（刪走 2026-12-13 覆核日）、`Dashboard 開發總覽`（Q2／Q7／Q8 註記）
- **風險**：零。冇 code 改動、冇 schema 改動、冇排程改動。唯一風險係「改漏文件」令狀態仍然矛盾 —— 所以 tasks 逐項列出。

## 唔屬於呢個 change 的範圍

- 唔做 vault → Supabase 遷移
- 唔做 vault 退役
- 唔改 Q4／Q5／Q6（資料保留期）—— 仍然未定
- 唔改 capture 雙寫行為
