## MODIFIED Requirements

### Requirement: Vault 角色限定為觀察標本

Vault SHALL NOT 作為任何新系統功能的資料源。具體：

- `briefing/fetch` CLI SHALL NOT 讀 vault
- `daily-briefing` skill 的資料讀取 SHALL NOT 讀 vault
- Dashboard SHALL NOT 讀 vault

Vault 只由 capture 的 subagent 寫入，供 Dickson 無限期觀察。Vault SHALL 與 dashboard 長期並存，冇退役期限、冇遷移計劃（2026-11-29 D2 決定：獨立試行）。

#### Scenario: Briefing 唔讀 vault

- **WHEN** briefing 產生
- **THEN** 所有資料來自 Supabase（`events`、`tasks`、`cycle_days`、`system_meta`）

#### Scenario: Vault 停止更新唔影響 briefing

- **WHEN** vault 停止寫入（例如 Dickson 手動停用 subagent）
- **THEN** briefing 照常運作

#### Scenario: Vault 唔會退役

- **WHEN** 有人問 vault 幾時退役或幾時遷移入 Supabase
- **THEN** 系統 SHALL 答「vault 長期並存、冇退役期限」，並指出原 Phase 5 的遷移與退役範圍已作廢（見 `Phase 5 決策記錄.md`）

#### Scenario: 學年尾之後 vault 仍然照寫

- **WHEN** 學年結束後有 capture 寫入
- **THEN** capture 仍然雙寫（Supabase 為真相、vault 為觀察標本），唔會因為「觀察期已過」而停止 vault 寫入
