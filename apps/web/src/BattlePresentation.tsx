import { useState } from "react";
import type { Battle } from "../../../packages/domain/src/battle";
import { hpPresentation } from "./battleHpPresentation";
import type { NamedEntry } from "./CatalogChoice";

import { type ImageUse, pokemonImage } from "./pokemonImages";

export function pokemonName(species: NamedEntry[], speciesId?: string) {
  if (speciesId === undefined) return "未知のポケモン";
  return (
    species.find((entry) => entry.id === speciesId)?.nameJa?.trim() ||
    "名称不明"
  );
}

export function PokemonFrame({
  name,
  form,
  use = "icon",
}: {
  name: string;
  form?: string | undefined;
  use?: ImageUse;
}) {
  const src = pokemonImage(form, use);
  const [failed, setFailed] = useState<string>();
  const available = src && failed !== src;
  return (
    <div className="pokemon-frame">
      {available ? (
        <img
          key={src}
          className="pokemon-image"
          src={src}
          referrerPolicy="no-referrer"
          loading="lazy"
          alt=""
          onError={() => setFailed(src)}
        />
      ) : (
        <span className="pokemon-placeholder" aria-hidden="true">
          ◇
        </span>
      )}
      <span>
        {name || "未知のポケモン"}
        {!available && (
          <small>{src ? "画像を表示できません" : " / 画像未提供"}</small>
        )}
      </span>
    </div>
  );
}

export function BattlefieldPreview({
  battle,
  species,
}: {
  battle: Battle;
  species: NamedEntry[];
}) {
  return (
    <section aria-label="実際の場" className="battle-field">
      {(["own", "opponent"] as const).map((side) => {
        const member = battle[side].find(
          (member) =>
            member && member.id === battle.latest?.activeSlots[side][0],
        );
        const row = battle.latest?.pokemon.find(
          (row) => row.pokemonId === member?.id,
        );
        const hp = hpPresentation(row);
        return (
          <div key={side} className={`battle-side battle-side-${side}`}>
            <h4>{side === "own" ? "自分の場" : "相手の場"}</h4>
            <PokemonFrame
              form={member?.speciesId}
              use="artwork"
              name={pokemonName(species, member?.speciesId)}
            />
            <p className="battle-hp">HP: {hp.label}</p>
            {hp.value !== null && hp.maximum ? (
              <progress
                aria-label={`${side === "own" ? "自分" : "相手"}の現在HP`}
                value={hp.value}
                max={hp.maximum}
              />
            ) : (
              <p>HPゲージ未確認</p>
            )}
          </div>
        );
      })}
    </section>
  );
}

export const opponentMockFixture = [
  "耐久重視（合成候補）",
  "攻撃重視（合成候補）",
] as const;

export function OpponentMock({ id }: { id?: string } = {}) {
  return (
    <section
      id={id}
      tabIndex={-1}
      className="battle-mock"
      aria-label="相手の型推定と環境統計モック"
    >
      <h3>相手の型推定</h3>
      <strong className="battle-mock-badge">モック・未接続</strong>
      <p>配置確認用の仮データです。実際の候補・確率ではありません。</p>
      <ul>
        {opponentMockFixture.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
      <h3>環境統計</h3>
      <p>モック・未接続。使用率・母数・出典は未取得です。</p>
      <p>
        実データとの接続仕様が確定したら対応します。判明情報や計算には使用しません。
      </p>
    </section>
  );
}
