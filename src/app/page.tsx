import Link from "next/link";

import { PlanCard } from "./ui/PlanCard";

import { PLAN_ORDER, PLANS } from "@/lib/plans";
import { getCurrentUser } from "@/lib/session";

export default async function Home() {
  const user = await getCurrentUser();

  return (
    <>
      <section className="hero">
        <h1>Видеовстречи в браузере без установки</h1>
        <p>
          Чусофт встреча — созвоны, планёрки и вебинары по одной ссылке. Гостям не нужна регистрация, данные хранятся в
          России.
        </p>
        <div className="row" style={{ justifyContent: "center" }}>
          <Link href={user ? "/account" : "/register"} className="btn">
            {user ? "Создать встречу" : "Начать бесплатно"}
          </Link>
          <a href="#plans" className="btn btn-secondary">
            Тарифы
          </a>
        </div>
      </section>

      <section id="plans">
        <h2>Тарифы</h2>
        <div className="plans">
          {PLAN_ORDER.map((id) => (
            <PlanCard key={id} plan={PLANS[id]}>
              <Link href={user ? "/account" : "/register"} className={id === "free" ? "btn btn-secondary" : "btn"}>
                {id === "free" ? "Начать бесплатно" : "Подключить"}
              </Link>
            </PlanCard>
          ))}
        </div>
      </section>
    </>
  );
}
