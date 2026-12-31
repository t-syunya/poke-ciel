import type { CalculationResult } from "../../../../../packages/domain/src/index";
import {
  BattleDamageDisplay,
  type BattleDamageDisplayState,
  type BattleDamageRow,
} from "../../BattleDamageDisplay";
import type { ComponentExample } from "../ComponentCatalog";

const title = "表示例: 実際の状態で計算";
const rows: readonly BattleDamageRow[] = [
  { key: "own", side: "own", moveName: "10まんボルト", critical: false },
  {
    key: "opponent",
    side: "opponent",
    moveName: "フレアドライブ",
    critical: true,
  },
];
const versions = {
  rulesetId: "catalog-example",
  dataVersion: "catalog-example",
  engineVersion: "catalog-example",
};

function distribution(from: number, to: number) {
  return {
    condition: "unconditional" as const,
    outcomes: [
      { damage: from, probability: 0.5 },
      { damage: to, probability: 0.5 },
    ],
  };
}

function success(from: number, to: number): CalculationResult {
  return {
    status: "success",
    versions,
    verified: true,
    distribution: distribution(from, to),
  };
}

function partial(from: number, to: number): CalculationResult {
  return {
    status: "partial",
    versions,
    verified: false,
    distribution: distribution(from, to),
    assumptions: ["合成入力"],
    warnings: ["未検証"],
  };
}

const unsupported: CalculationResult = {
  status: "unsupported",
  versions,
  reason: "未対応",
};

const successState: BattleDamageDisplayState = {
  status: "complete",
  results: [success(185, 211), success(42, 56)],
};
const unsupportedState: BattleDamageDisplayState = {
  status: "complete",
  results: [unsupported, unsupported],
};
const partialState: BattleDamageDisplayState = {
  status: "complete",
  results: [partial(170, 196), partial(36, 48)],
};

function display(state: BattleDamageDisplayState) {
  return <BattleDamageDisplay title={title} rows={rows} state={state} />;
}

export const battleDamageDisplayExample: ComponentExample = {
  name: "BattleDamageDisplay",
  states: [
    { name: "通常範囲", render: () => display(successState) },
    {
      name: "計算中",
      render: () => display({ status: "calculating" }),
    },
    { name: "未対応", render: () => display(unsupportedState) },
    { name: "失敗", render: () => display({ status: "failed" }) },
    { name: "未検証警告", render: () => display(partialState) },
  ],
};
