# Tasks: vault-permanent-coexistence

> 純 spec + 文件改動，**零 code 改動**。唔需要 `opencode build`。
> 每項改完即刻 grep 驗證，唔留「改漏一處」的狀態矛盾。

## 1. Spec

- [x] 1.1 寫 delta spec（`specs/capture-dual-write/spec.md`：MODIFIED requirement + 2 個新 scenario）
- [x] 1.2 `openspec validate "vault-permanent-coexistence" --strict` 通過

## 2. 文件對齊（改完逐項 grep 驗證）

- [x] 2.1 `PROJECT.md` §1：Phase 5 由「待遷移」改為「已改寫：獨立試行，無限期」
- [x] 2.2 `PROJECT.md` §2.3：vault 一行改為「長期並存、dashboard 唔讀唔寫」
- [x] 2.3 `Phase 5 決策記錄.md`（repo 外）：刪走「2026-12-13 檢視日」整段，改為無限期
- [x] 2.4 `Dashboard 開發總覽 v0.4.md`（repo 外）：Phase 5 段 + Q2／Q7／Q8 註記改為「已作廢／無限期」
- [x] 2.5 grep 全 repo（**排除** `openspec/changes/`、`openspec/changes/archive/`、`.ai/`）確認冇殘留「2026-12-13」「觀察至學年尾」「Phase 5 才遷移」

## 3. Archive 與收工

- [x] 3.1 `openspec archive "vault-permanent-coexistence"`（會 merge delta 入主 spec）
- [x] 3.2 檢查主 spec `## Purpose` 有冇被覆蓋成 TBD；有就填返
- [x] 3.3 `openspec validate --all --strict` 全綠
- [x] 3.4 `npm run docs:check -- --no-l4` 全綠
- [x] 3.5 commit

## 驗收標準（Gate 1 要 Dickson 批）

1. `openspec validate "vault-permanent-coexistence" --strict` exit 0
2. 主 spec `capture-dual-write` 的「Vault 角色限定為觀察標本」**唔再出現「學年尾」**，並出現「無限期」「冇退役期限」
3. 同一 requirement 有 4 個 scenario（原 2 個 + 「Vault 唔會退役」+「學年尾之後 vault 仍然照寫」）
4. grep 零命中（排除 `openspec/changes/`、`openspec/changes/archive/`、`.ai/` 三個歷史／變更目錄）：`2026-12-13`、`觀察至學年尾`、`Phase 5 才遷移`
5. `openspec validate --all --strict` 全綠、`npm run docs:check -- --no-l4` 全綠
6. **零 code 改動**：`git diff --stat` 唔出現 `src/`、`briefing/`、`supabase/`、`n8n/`
