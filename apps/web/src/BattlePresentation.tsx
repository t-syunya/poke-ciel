import { useState } from "react";
import type {
  Battle,
  BattleMember,
  BattleState,
} from "../../../packages/domain/src/battle";
import type { InferenceResult } from "../../../packages/domain/src/index";
import {
  battleSelectionEntries,
  type CalculationTargets,
} from "./battleCalculationModel";
import { hpPresentation } from "./battleHpPresentation";
import type { NamedEntry } from "./CatalogChoice";
import { catalogDisplayName, statLabels } from "./freeCalculationPresentation";
import { inferenceReason } from "./inferencePresentation";
import { natureChoices } from "./NatureChoice";

import { type ImageUse, pokemonImage } from "./pokemonImages";

export function pokemonName(species: NamedEntry[], speciesId?: string) {
  if (speciesId === undefined) return "未知のポケモン";
  return (
    species.find((entry) => entry.id === speciesId)?.nameJa?.trim() ||
    "名称不明"
  );
}

export function BattleSelectionSummary({
  members,
  species,
}: {
  members: (BattleMember | null)[];
  species: NamedEntry[];
}) {
  const selected = battleSelectionEntries(members).filter(
    (entry) => entry.member.selection.status === "selected",
  );
  const lead = selected.find((entry) => entry.lead);
  const orderText = selected.length
    ? selected
        .map((entry) => {
          const name = pokemonName(species, entry.member.speciesId);
          return entry.order === null
            ? `${name}（順序未指定）`
            : `${entry.order}. ${name}`;
        })
        .join("、")
    : "未指定";
  return (
    <p className="battle-selection-summary">
      先発: {lead ? pokemonName(species, lead.member.speciesId) : "未指定"} /
      選出順: {orderText}
    </p>
  );
}

export function PokemonFrame({
  name,
  form,
  use = "icon",
  hp,
  hpLabel,
}: {
  name: string;
  form?: string | undefined;
  use?: ImageUse;
  hp?: BattleState["pokemon"][number] | undefined;
  hpLabel?: string | undefined;
}) {
  const src = pokemonImage(form, use);
  const [failed, setFailed] = useState<string>();
  const available = src && failed !== src;
  const hpView = hpPresentation(hp);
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
      {hpLabel && (
        <>
          <p className="battle-hp">HP: {hpView.label}</p>
          {hpView.value !== null && hpView.maximum ? (
            <progress
              aria-label={hpLabel}
              value={hpView.value}
              max={hpView.maximum}
            />
          ) : (
            <p>HPゲージ未確認</p>
          )}
        </>
      )}
    </div>
  );
}

export function BattlefieldPreview({
  battle,
  species,
  targets,
}: {
  battle: Battle;
  species: NamedEntry[];
  targets?: CalculationTargets;
}) {
  const calculationTarget = targets !== undefined;
  return (
    <section
      aria-label={calculationTarget ? "計算対象の場" : "実際の場"}
      className="battle-field"
    >
      {(["own", "opponent"] as const).map((side) => {
        const activeMemberId = battle.latest?.activeSlots[side][0];
        const displayedMemberId = calculationTarget
          ? targets[side]
          : activeMemberId;
        const member = battle[side].find(
          (member) => member && member.id === displayedMemberId,
        );
        const activeMember = battle[side].find(
          (member) => member && member.id === activeMemberId,
        );
        const row = battle.latest?.pokemon.find(
          (row) => row.pokemonId === member?.id,
        );
        const sideLabel = side === "own" ? "自分" : "相手";
        return (
          <div key={side} className={`battle-side battle-side-${side}`}>
            <h4>
              {calculationTarget
                ? `${sideLabel}の計算対象`
                : `${sideLabel}の場`}
            </h4>
            {calculationTarget && activeMemberId !== displayedMemberId && (
              <p>
                実際の場:{" "}
                {activeMember
                  ? pokemonName(species, activeMember.speciesId)
                  : "未選択"}
              </p>
            )}
            <PokemonFrame
              form={member?.speciesId}
              use="artwork"
              name={pokemonName(species, member?.speciesId)}
              hp={row}
              hpLabel={`${calculationTarget ? "計算対象の" : ""}${sideLabel}の現在HP`}
            />
          </div>
        );
      })}
    </section>
  );
}

export type OpponentInferenceState = {
  status: "idle" | "loading" | "ready" | "unavailable";
  result: InferenceResult | null;
  battleId?: string;
};

function approximateScore(weight: number) {
  if (weight === 0) return "0%";
  const percent = weight * 100;
  if (percent < 0.01) return "<0.01%";
  return `${Number(percent.toFixed(2))}%`;
}

function candidateStatPoints(
  points: NonNullable<
    InferenceResult["candidates"][number]["build"]["statPoints"]
  > | null,
) {
  if (points === null) return "未指定";
  return (Object.keys(statLabels) as (keyof typeof statLabels)[])
    .map((stat) => `${statLabels[stat]} ${points[stat]}`)
    .join(" / ");
}

function inferenceWarnings(result: InferenceResult) {
  const warnings: string[] = [];
  if (result.versions.metaVersion === null) warnings.push("環境参照なし");
  if (result.search.unexplored > 0)
    warnings.push(`未探索 ${result.search.unexplored} 件`);
  if (result.search.cutoffReason !== null) warnings.push("探索打切り");
  if (result.search.generation?.complete === false)
    warnings.push("候補生成未完了");
  return warnings;
}

function OpponentKnownInfo({
  opponent,
  species,
  facts,
}: {
  opponent: BattleMember | null;
  species: NamedEntry[];
  facts?: { moves: NamedEntry[]; abilities: NamedEntry[]; items: NamedEntry[] };
}) {
  if (!opponent) return <p>現在の対面相手は未選択です。</p>;
  const moves = opponent.revealed.moves.map((id) =>
    catalogDisplayName(facts?.moves ?? [], id),
  );
  const known = <span className="battle-known-status">判明</span>;
  const unknown = <span className="battle-unknown-status">未判明</span>;
  return (
    <div className="battle-inference-known">
      <p>
        <strong>{pokemonName(species, opponent.speciesId)}</strong>
      </p>
      <p>
        <strong>技:</strong>{" "}
        {moves.length ? (
          <>
            {known} {moves.join("、")}
          </>
        ) : (
          unknown
        )}
      </p>
      <p>
        <strong>特性:</strong>{" "}
        {opponent.revealed.abilityId ? (
          <>
            {known}{" "}
            {catalogDisplayName(
              facts?.abilities ?? [],
              opponent.revealed.abilityId,
            )}
          </>
        ) : (
          unknown
        )}
      </p>
      <p>
        <strong>持ち物:</strong>{" "}
        {opponent.revealed.itemId === null ? (
          <>
            {known}・<span>なし</span>
          </>
        ) : typeof opponent.revealed.itemId === "string" ? (
          <>
            {known}{" "}
            {catalogDisplayName(facts?.items ?? [], opponent.revealed.itemId)}
          </>
        ) : (
          unknown
        )}
      </p>
    </div>
  );
}

export function OpponentInference({
  id,
  inference = { status: "idle", result: null },
  opponent = null,
  species = [],
  facts,
  onRetry,
}: {
  id?: string;
  inference?: OpponentInferenceState;
  opponent?: BattleMember | null;
  species?: NamedEntry[];
  facts?: { moves: NamedEntry[]; abilities: NamedEntry[]; items: NamedEntry[] };
  onRetry?: () => void;
} = {}) {
  const result = inference.status === "ready" ? inference.result : null;
  const warnings = result ? inferenceWarnings(result) : [];
  return (
    <section
      id={id}
      tabIndex={-1}
      className="battle-mock"
      aria-label="相手の型推定と判明済みの情報"
    >
      <h3>相手の型推定</h3>
      <h4>推定候補</h4>
      {inference.status === "loading" && <p>推定結果を読み込み中です。</p>}
      {inference.status === "unavailable" && (
        <div className="battle-inference-status">
          <p>
            未保存、期限切れ、または取得できませんでした。再確認してください。
          </p>
          <button type="button" disabled={!onRetry} onClick={onRetry}>
            再確認
          </button>
        </div>
      )}
      {(inference.status === "idle" ||
        (inference.status === "ready" && result === null)) && (
        <p>推定結果なし。現在の対戦に表示できる推定結果はありません。</p>
      )}
      {result && (
        <>
          {warnings.length > 0 && (
            <p className="battle-inference-warning">
              注意: {warnings.join("、")}
              です。欠損した確率・候補は補完していません。
            </p>
          )}
          {result.contradictions.map((text) => (
            <p key={text} role="alert" className="battle-inference-warning">
              矛盾: {text}
            </p>
          ))}
          <details>
            <summary>観測ごとの適用根拠・未検証状態</summary>
            {result.evidence === undefined ? (
              <p>この旧形式の結果には根拠が保存されていません。</p>
            ) : result.evidence.length === 0 ? (
              <p>評価された観測はありません。</p>
            ) : (
              <ul>
                {result.evidence.map((row, index) => (
                  <li key={`${row.candidateId}:${index}`}>
                    候補 {row.candidateId} / イベント {row.eventId}:{" "}
                    {row.applied ? "適用" : "不適用"}、
                    {inferenceReason(row.reason)}
                    {row.applied && row.likelihood !== null
                      ? `（尤度 ${row.likelihood}）`
                      : ""}
                  </li>
                ))}
              </ul>
            )}
          </details>
          {result.candidates.length ? (
            <ul className="battle-inference-candidates">
              {result.candidates.map((candidate, index) => (
                <li
                  key={`${candidate.build.id}:${index}`}
                  className="battle-inference-candidate"
                >
                  <p>候補 {candidate.build.id}</p>
                  <p>
                    <strong>
                      {pokemonName(species, candidate.build.speciesId)}
                    </strong>{" "}
                    <span className="battle-inference-tag">推定</span>
                  </p>
                  <p>
                    <strong>性格:</strong>{" "}
                    {candidate.build.natureId === null
                      ? "未指定"
                      : catalogDisplayName(
                          natureChoices,
                          candidate.build.natureId,
                        )}
                  </p>
                  <p>
                    <strong>配分:</strong>{" "}
                    {candidateStatPoints(candidate.build.statPoints)}
                  </p>
                  <p>
                    <strong>特性:</strong>{" "}
                    {candidate.build.abilityId === null
                      ? "未指定"
                      : catalogDisplayName(
                          facts?.abilities ?? [],
                          candidate.build.abilityId,
                        )}
                  </p>
                  <p>
                    <strong>持ち物:</strong>{" "}
                    {candidate.build.itemId === null
                      ? "なし"
                      : catalogDisplayName(
                          facts?.items ?? [],
                          candidate.build.itemId,
                        )}
                  </p>
                  <p>
                    <strong>技:</strong>{" "}
                    {candidate.build.moves.length
                      ? candidate.build.moves
                          .map((id) =>
                            catalogDisplayName(facts?.moves ?? [], id),
                          )
                          .join("、")
                      : "未指定"}
                  </p>
                  <p>
                    探索済み候補内の近似スコア:{" "}
                    {approximateScore(candidate.weight)}
                  </p>
                  <p>
                    環境確率: {candidate.listed ? "未取得" : "なし（未掲載）"}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p>推定候補なし。</p>
          )}
        </>
      )}
      <h3>判明済みの情報</h3>
      <OpponentKnownInfo
        opponent={opponent}
        species={species}
        {...(facts ? { facts } : {})}
      />
    </section>
  );
}
