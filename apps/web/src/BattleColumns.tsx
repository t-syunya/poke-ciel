import { type ReactNode, useEffect, useState } from "react";
import {
  type BattleLayout,
  parseBattleLayout,
  readBattleLayout,
  saveBattleLayout,
} from "./battleLayout";
import { workspaceStyles } from "./battlePresentationStyles";

export function BattleColumns({
  children,
  persistLayout = true,
}: {
  children: ReactNode;
  persistLayout?: boolean;
}) {
  const [layout, setLayout] = useState<BattleLayout>({ own: 25, opponent: 25 });
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!persistLayout) return;
    try {
      setLayout(readBattleLayout(window.localStorage));
    } catch {
      setMessage("幅の設定を読み込めません。初期値を使います。");
    }
  }, [persistLayout]);
  function resize(side: keyof BattleLayout, width: number) {
    try {
      const next = parseBattleLayout({ ...layout, [side]: width });
      setLayout(next);
      if (!persistLayout) {
        setMessage("");
        return;
      }
      try {
        saveBattleLayout(window.localStorage, next);
        setMessage("");
      } catch {
        setMessage("幅は変更しましたが、端末への設定保存に失敗しました。");
      }
    } catch {
      setMessage("中央の幅を40%以上確保してください。");
    }
  }
  return (
    <>
      <style>{workspaceStyles}</style>
      <fieldset className="battle-layout-controls">
        <legend>カラム幅</legend>
        <p>
          1051px以上は3列で表示幅を調整できます。651〜1050pxは2列、650px以下は1列で並びます。
        </p>
        {(["own", "opponent"] as const).map((side) => (
          <label key={side}>
            {side === "own" ? "手持ち" : "推定"}（{layout[side]}%）
            <input
              type="range"
              aria-label={`${side === "own" ? "手持ち" : "推定"}のカラム幅`}
              min={15}
              max={Math.min(
                35,
                60 - layout[side === "own" ? "opponent" : "own"],
              )}
              step={1}
              value={layout[side]}
              onChange={(e) => resize(side, Number(e.target.value))}
            />
          </label>
        ))}
        {message && <output>{message}</output>}
      </fieldset>
      <div
        className="battle-columns"
        style={{
          display: "grid",
          gridTemplateColumns: `minmax(0, ${layout.own}fr) minmax(0, ${100 - layout.own - layout.opponent}fr) minmax(0, ${layout.opponent}fr)`,
          gap: "1rem",
        }}
      >
        {children}
      </div>
    </>
  );
}
