import { useState } from "react";
import { pokemonImage } from "../pokemonImages";

/** Pure resolution order for tests: icon, then official artwork, then none. */
export function mockImageSources(form: string | undefined) {
  return {
    icon: pokemonImage(form, "icon"),
    artwork: pokemonImage(form, "artwork"),
  };
}

/**
 * Mock-only image component. The shared `PokemonFrame` is icon-only, so the
 * mock falls back icon -> artwork -> "◇ + name" without touching production.
 */
export function MockPokemonImage({
  form,
  name,
  className,
}: {
  form: string | undefined;
  name: string;
  className?: string;
}) {
  const { icon, artwork } = mockImageSources(form);
  const [src, setSrc] = useState<string | null>(icon ?? artwork ?? null);
  const [failed, setFailed] = useState(!src);
  if (failed || !src) {
    return (
      <span
        className={`mock-image-fallback${className ? ` ${className}` : ""}`}
        title={name}
        role="img"
        aria-label={name}
      >
        ◇<span className="mock-image-name">{name}</span>
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className={className}
      onError={() => {
        if (icon && src !== icon && artwork && artwork !== icon) {
          setSrc(artwork);
          return;
        }
        if (icon && src === icon && artwork && artwork !== icon) {
          setSrc(artwork);
          return;
        }
        setFailed(true);
      }}
    />
  );
}
