import { createServer, type PluginOption } from "vite";
import pages from "../src/data/pageMetadata.json";
import { SHARE_IMAGE, SITE_ORIGIN } from "../src/utils/pageMetadata";

const staticPages = new Set(["/contact", "/privacy-policy", "/terms"]);
const root = '<div id="root"></div>';

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function publicPage(template: string, route: string, [title, description]: string[], markup: string) {
  const url = SITE_ORIGIN + route;
  const openGraph = { title, description, url, image: SHARE_IMAGE, type: "website", site_name: "TailgateTime" };
  const twitter = { card: "summary_large_image", title, description, image: SHARE_IMAGE };
  const tags = [
    `<link rel="canonical" href="${url}" />`,
    ...Object.entries(openGraph).map(([key, value]) => `<meta property="og:${key}" content="${escape(value)}" />`),
    ...Object.entries(twitter).map(([key, value]) => `<meta name="twitter:${key}" content="${escape(value)}" />`)
  ];
  return template
    .replace(/<title>.*?<\/title>/s, () => `<title>${escape(title)}</title>`)
    .replace(/<meta name="description"[^>]*>/, () => `<meta name="description" content="${escape(description)}" />`)
    .replace("</head>", () => tags.join("\n") + "\n</head>")
    .replace(root, () => `<div id="root">${markup}</div>`);
}

export function publicMetadataPlugin(): PluginOption {
  return {
    name: "public-page-metadata",
    apply: "build",
    enforce: "post",
    async generateBundle(_options, bundle) {
      const index = bundle["index.html"];
      if (index?.type !== "asset" || !String(index.source).includes(root)) {
        throw new Error("Missing site template or React mount point");
      }
      const template = String(index.source);
      // Firebase serves this shell on deep links outside the public allowlist.
      // It must never contain the homepage body or a canonical URL pointing to it.
      this.emitFile({
        type: "asset",
        fileName: "app-shell.html",
        source: template
          .replace(/<title>.*?<\/title>/s, "<title>TailgateTime</title>")
          .replace(/<meta name="description"[^>]*>/, '<meta name="robots" content="noindex" />')
          .replace(root, '<div id="root"><noscript>Enable JavaScript to open the app. <a href="/">Visit TailgateTime</a></noscript></div>')
      });

      // Compile the same TSX as the browser without a listening port, browser
      // session, Firebase configuration, or a second production JS bundle.
      const renderer = await createServer({
        configFile: false,
        envFile: false,
        appType: "custom",
        server: { middlewareMode: true, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true },
        esbuild: { jsx: "automatic" }
      });
      try {
        const { renderPublicPage } = await renderer.ssrLoadModule("/scripts/render-public.tsx");
        for (const [route, metadata] of Object.entries(pages)) {
          if (staticPages.has(route)) continue;
          const source = publicPage(template, route, metadata, renderPublicPage(route));
          if (route === "/") {
            index.source = source;
          } else {
            this.emitFile({ type: "asset", fileName: `${route.slice(1)}.html`, source });
          }
        }
      } finally {
        await renderer.close();
      }
    }
  };
}
