import type { ReactNode } from "react";

import { getConfig } from "@/lib/config";
import { formatRub, planHighlights, type Plan } from "@/lib/plans";

export function PlanCard({ plan, current, children }: { plan: Plan; current?: boolean; children?: ReactNode }) {
  return (
    <div className={`card plan${current ? " current" : ""}`}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>{plan.name}</h3>
        {current ? <span className="badge">Ваш тариф</span> : null}
      </div>
      <div className="price">
        {plan.priceRub === 0 ? "Бесплатно" : formatRub(plan.priceRub)}
        {plan.priceRub > 0 ? <small> / месяц</small> : null}
      </div>
      <ul>
        {planHighlights(plan, getConfig().serverFeatures).map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      {children}
    </div>
  );
}
