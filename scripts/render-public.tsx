import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import Home from "../src/pages/Home";
import About from "../src/pages/About";
import Marketing from "../src/pages/Marketing";
import { DiscoverIntro } from "../src/components/DiscoverIntro";
import { PublicTopNav } from "../src/components/PublicTopNav";
import SiteFooter from "../src/components/SiteFooter";

// Never snapshot events, search results, personalized filters or sample data.
function Discover() {
  return (
    <div className="public-page">
      <PublicTopNav />
      <main className="discover-public-shell">
        <section className="gd-find">
          <h1>Discover</h1>
          <DiscoverIntro />
          <noscript><p>Enable JavaScript to search live listings and see the map.</p></noscript>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

const routes = {
  "/": Home,
  "/about": About,
  "/discover": Discover,
  "/pricing": Marketing,
  "/features": Marketing,
  "/customers": Marketing,
  "/vs/gatherly": Marketing,
  "/vs/eventbrite": Marketing
};

export function renderPublicPage(path: keyof typeof routes) {
  const Page = routes[path];
  if (!Page) throw new Error(`No public page for ${path}`);
  return renderToStaticMarkup(<StaticRouter location={path}><Page /></StaticRouter>);
}
