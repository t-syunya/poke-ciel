export const workspaceStyles = `
.battle-columns { color: #172b40; align-items: start; }
.battle-columns > section { min-width: 0; background: #f5f8fc; border: 1px solid #bdcddd; border-radius: 12px; padding: 12px; }
.battle-own { grid-column: 1; grid-row: 1; }
.battle-center { grid-column: 2; grid-row: 1; }
.battle-mock { grid-column: 3; grid-row: 1; }
.battle-known { grid-column: 1 / -1; grid-row: 2; display: flex; flex-wrap: wrap; gap: 12px; }
.battle-known h3 { flex-basis: 100%; }
.battle-known > fieldset { flex: 1 1 220px; }
.battle-columns fieldset { min-width: 0; margin: 8px 0; border: 1px solid #bdcddd; border-radius: 8px; }
.battle-columns label { display: inline-flex; flex-wrap: wrap; gap: 4px; margin: 4px; max-width: 100%; }
.battle-columns input, .battle-columns select { max-width: 100%; min-width: 0; }
.battle-columns button { padding: 8px; margin: 3px; cursor: pointer; }
.battle-columns :focus-visible { outline: 3px solid #006aab; outline-offset: 2px; }
.battle-columns [aria-pressed="true"] { background: #d6ecff; border: 2px solid #006aab; }
.battle-columns table { width: 100%; table-layout: fixed; overflow-wrap: anywhere; }
.battle-columns th, .battle-columns td { padding: 4px; text-align: left; }
.pokemon-frame { display: flex; align-items: center; gap: 8px; margin: 8px 0; overflow-wrap: anywhere; }
.pokemon-placeholder { display: grid; place-items: center; width: 64px; height: 64px; flex: 0 0 64px; background: #e0e8f0; border: 1px dashed #70869b; border-radius: 8px; font-size: 28px; }
.battle-field, .battle-comparisons { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.battle-field progress { width: 100%; accent-color: #168454; }
@media (max-width: 1000px) {
.battle-columns { display: flex !important; flex-direction: column; }
.battle-columns > section { box-sizing: border-box; width: 100%; }
.battle-own { order: 0; } .battle-center { order: 1; } .battle-mock { order: 2; } .battle-known { order: 3; }
}
@media (max-width: 540px) { .battle-comparisons, .battle-field { grid-template-columns: minmax(0, 1fr); } }
`;
