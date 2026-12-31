import { BattlefieldPreview } from "../../BattlePresentation";
import type { ComponentExample } from "../ComponentCatalog";
import { syntheticBattle, syntheticSpecies } from "./syntheticBattle";

export const battlefieldPreviewExample: ComponentExample = {
  name: "BattlefieldPreview",
  states: [
    {
      name: "交代後",
      render: () => (
        <BattlefieldPreview
          battle={syntheticBattle}
          species={syntheticSpecies}
        />
      ),
    },
  ],
};
