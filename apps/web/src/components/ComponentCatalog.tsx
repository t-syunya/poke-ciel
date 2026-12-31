import type { ReactNode } from "react";

export type ComponentExample = {
  name: string;
  states: { name: string; render: () => ReactNode }[];
};

export function ComponentCatalog({
  examples,
}: {
  examples: ComponentExample[];
}) {
  return (
    <section
      className="ui-card component-catalog"
      aria-labelledby="component-catalog-title"
    >
      <h2 id="component-catalog-title">部品名・状態</h2>
      {examples.map((example) => (
        <section
          key={example.name}
          className="component-catalog-entry"
          aria-label={example.name}
        >
          <h3>{example.name}</h3>
          <div className="component-catalog-states">
            {example.states.map((state) => (
              <div key={state.name} className="component-catalog-state">
                <h4>{state.name}</h4>
                <div className="component-catalog-preview">
                  {state.render()}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </section>
  );
}
