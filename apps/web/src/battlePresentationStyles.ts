export const workspaceStyles = `
.battle-navigation { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
.battle-navigation a { color: #174b78; background: #eef5fc; border: 1px solid #a2bdd5; border-radius: 8px; padding: 10px 12px; text-underline-offset: 3px; }
.battle-layout-controls { border: 1px solid #bdcddd; border-radius: 8px; margin: 12px 0; }
.battle-layout-controls p { margin: 4px 0 8px; }
.battle-layout-controls label { display: inline-flex; flex-wrap: wrap; gap: 8px; margin: 4px 12px 4px 0; }
.battle-columns { color: #172b40; align-items: start; }
.battle-columns > section, .battle-side-column > section { min-width: 0; background: #f5f8fc; border: 1px solid #bdcddd; border-radius: 12px; padding: 12px; scroll-margin-top: 16px; overflow-wrap: anywhere; }
.battle-side-column { display: grid; gap: 1rem; min-width: 0; }
.battle-side-column { grid-column: 3; grid-row: 1; }
.battle-columns h3 { margin: 0 0 12px; font-size: 1.1rem; }
.battle-section-hint { margin: 0 0 12px; color: #405870; font-size: .9rem; line-height: 1.6; }
.battle-selection-summary { margin: 0 0 12px; padding: 8px 10px; border-left: 3px solid #5750c7; border-radius: 6px; background: #eef1fa; color: #27324a; font-size: .9rem; line-height: 1.6; overflow-wrap: anywhere; }
.battle-known > .battle-selection-summary { flex-basis: 100%; margin: 0; }
.battle-own { grid-column: 1; grid-row: 1; }
.battle-center { grid-column: 2; grid-row: 1; }
.battle-known { grid-column: 1 / 3; grid-row: 2; display: flex; flex-wrap: wrap; gap: 12px; }
.battle-known h3, .battle-known > .battle-section-hint { flex-basis: 100%; margin-bottom: 0; }
.battle-known > fieldset { flex: 1 1 220px; }
.battle-columns fieldset { min-width: 0; margin: 8px 0; border: 1px solid #bdcddd; border-radius: 8px; background: #fff; }
.battle-columns legend { font-weight: 600; padding: 0 4px; }
.battle-columns label { display: inline-flex; flex-wrap: wrap; gap: 4px; margin: 4px; max-width: 100%; }
.battle-columns input, .battle-columns select { max-width: 100%; min-width: 0; }
.battle-columns button { padding: 8px; margin: 3px; max-width: 100%; white-space: normal; }
.battle-columns [aria-pressed="true"] { background: #d6ecff; border: 2px solid #006aab; }
.battle-columns table { width: 100%; table-layout: fixed; overflow-wrap: anywhere; }
.battle-columns th, .battle-columns td { padding: 4px; text-align: left; }
.pokemon-frame { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; margin: 8px 0; overflow-wrap: anywhere; }
.pokemon-frame > span:not(.pokemon-placeholder) { min-width: 0; max-width: 100%; }
.pokemon-frame > .battle-hp, .pokemon-frame > p, .pokemon-frame > progress { flex: 0 1 100%; min-width: 0; max-width: 100%; }
.pokemon-image { width: 64px; height: 64px; flex: 0 0 64px; object-fit: contain; }
.pokemon-placeholder { display: grid; place-items: center; width: 64px; height: 64px; flex: 0 0 64px; background: #e0e8f0; border: 1px dashed #70869b; border-radius: 8px; font-size: 28px; }
.pokemon-frame small { display: block; color: #405870; font-size: .75rem; }
.battle-field, .battle-comparisons { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.battle-side { min-width: 0; border: 1px solid #b0c6db; border-radius: 10px; background: #fff; padding: 10px; }
.battle-side h4 { margin: -10px -10px 10px; padding: 8px 10px; border-radius: 9px 9px 0 0; background: #dbeeff; }
.battle-side-opponent h4 { background: #f5deeb; }
.battle-hp { min-width: 0; max-width: 100%; font-weight: 700; font-variant-numeric: tabular-nums; margin: 8px 0; overflow-wrap: anywhere; }
.pokemon-frame progress { width: 100%; accent-color: #168454; }
.battle-center > section[aria-label="対戦計算の比較"] { margin: 16px 0; border-top: 2px solid #a2bdd5; padding-top: 12px; }
.battle-comparisons > section { min-width: 0; border: 1px solid #bdcddd; border-radius: 8px; background: #fff; padding: 8px; }
.battle-columns .battle-state-heading { margin: 20px 0 12px; border-top: 2px solid #a2bdd5; padding-top: 12px; }
.battle-mock p, .battle-mock li { line-height: 1.6; }
.battle-mock h3:not(:first-child) { border-top: 1px solid #bdcddd; padding-top: 16px; margin-top: 20px; }
.battle-mock h4 { margin: 8px 0; font-size: 1rem; }
.battle-inference-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.battle-inference-status p { margin: 0; }
.battle-inference-candidates { display: grid; gap: 8px; min-width: 0; margin: 0; padding: 0; list-style: none; }
.battle-inference-candidate { min-width: 0; padding: 10px; border: 1px solid #a2bdd5; border-radius: 8px; background: #fff; overflow-wrap: anywhere; }
.battle-inference-candidate p { min-width: 0; margin: 4px 0; overflow-wrap: anywhere; }
.battle-inference-tag { display: inline-block; padding: 2px 6px; border: 1px solid #557da3; border-radius: 6px; background: #e7f2fc; color: #174b78; font-size: .8rem; font-weight: 700; }
.battle-inference-warning { min-width: 0; margin: 8px 0; padding: 8px 10px; border-left: 3px solid #9a6b12; border-radius: 6px; background: #fff7df; color: #60480e; overflow-wrap: anywhere; }
.battle-inference-known { min-width: 0; padding: 10px; border: 1px solid #bdcddd; border-radius: 8px; background: #fff; overflow-wrap: anywhere; }
.battle-inference-known p { min-width: 0; margin: 4px 0; overflow-wrap: anywhere; }
.battle-known-status, .battle-unknown-status { display: inline-block; padding: 2px 6px; border: 1px solid #6c9f7e; border-radius: 6px; background: #e5f5ec; color: #225b37; font-size: .8rem; font-weight: 700; }
.battle-unknown-status { border-color: #909ca8; background: #f1f3f5; color: #405870; }
@media (max-width: 1050px) {
.battle-columns { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
.battle-side-column { grid-column: 1 / 3; grid-row: 2; }
.battle-known { grid-column: 1 / 3; grid-row: 3; }
}
@media (max-width: 650px) {
.battle-columns { grid-template-columns: minmax(0, 1fr) !important; }
.battle-own { grid-column: 1; grid-row: 1; }
.battle-center { grid-column: 1; grid-row: 2; }
.battle-side-column { grid-column: 1; grid-row: 3; }
.battle-known { grid-column: 1; grid-row: 4; }
}
@media (max-width: 540px) { .battle-comparisons, .battle-field { grid-template-columns: minmax(0, 1fr); } }
`;
