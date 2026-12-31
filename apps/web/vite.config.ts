import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export function shellVersion(entries: [string, string, string | Uint8Array][]) {
  const hash = createHash("sha256");
  for (const entry of [...entries].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    for (const field of entry) {
      const bytes = Buffer.from(field);
      hash.update(`${bytes.length}:`);
      hash.update(bytes);
    }
  }
  return hash.digest("hex").slice(0, 20);
}

// Derive the shell cache name from the actual bundle, so every release updates the SW.
export default defineConfig({
  build: {
    manifest: true,
    rollupOptions: {
      // Keep the calculation host as a separate module for future workspaces.
      input: {
        app: fileURLToPath(new URL("./index.html", import.meta.url)),
        calculation: fileURLToPath(
          new URL("./src/calculation.ts", import.meta.url),
        ),
      },
      preserveEntrySignatures: "strict",
    },
  },
  plugins: [
    {
      name: "versioned-offline-shell",
      apply: "build",
      moduleParsed({ id }) {
        // 開発専用の画面と合成データは、配信物にもオフラインキャッシュにも入れない。
        if (
          /\/apps\/web\/(demo\.html|src\/demo\/|components\.html|src\/components\/)/.test(
            id,
          )
        ) {
          this.error("開発専用の画面が本番ビルドから参照されています。");
        }
      },
      generateBundle(_, bundle) {
        const files = Object.keys(bundle).sort();
        const entries: [string, string, string | Uint8Array][] = [];
        for (const path of [
          "./index.html",
          "./public/manifest.webmanifest",
          "./public/icon.svg",
        ])
          entries.push([
            path,
            "public",
            readFileSync(new URL(path, import.meta.url)),
          ]);
        for (const file of files) {
          const item = bundle[file];
          if (item) {
            // Public files and emitted files share the same framed identity.
            entries.push([
              file,
              item.type,
              item.type === "chunk" ? item.code : item.source,
            ]);
          }
        }
        const assets = [
          "/",
          "/manifest.webmanifest",
          "/icon.svg",
          ...files.map((file) => `/${file}`),
        ];
        // Include policy-only changes in the generation without hashing the
        // cache name into itself. Public assets can stay identical on a release.
        const source = `
const CACHE=__SHELL_CACHE__;
const ASSETS=${JSON.stringify(assets)};
const STATE='poke-ciel-pwa-state';
const STATE_KEY='/active-shell';
const isShell=key=>typeof key==='string'&&key.startsWith('poke-ciel-shell-');
async function publication(){
  const response=await (await caches.open(STATE)).match(STATE_KEY);
  if(!response)return null;
  const value=await response.json();
  if(!value||!isShell(value.current)||!(value.previous===null||isShell(value.previous))||value.current===value.previous)throw new Error('invalid shell publication');
  return value;
}
async function predecessor(keys){
  const value=await publication();
  // Cache insertion order cannot identify an activated legacy release: an
  // interrupted install can be newer. Preserve every candidate on ambiguity.
  if(!value){
    const candidates=keys.filter(key=>isShell(key)&&key!==CACHE);
    if(candidates.length>1)throw new Error('ambiguous previous shell');
    return candidates[0]??null;
  }
  const previous=value.current===CACHE?value.previous:value.current;
  if(previous&&!keys.includes(previous))throw new Error('missing previous shell');
  return previous;
}
async function completeShell(keys){
  if(!keys.includes(CACHE))throw new Error('missing current shell');
  const current=await caches.open(CACHE);
  for(const path of ASSETS){
    const response=await current.match(path);
    if(!response||!response.ok)throw new Error('incomplete current shell');
  }
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const value=await publication();
  // A rollback can install the same content-addressed release as a currently
  // served generation. Never overwrite its bytes with a newer network response,
  // even if the install later fails. Repair requires a distinct release identity.
  if(value&&(value.current===CACHE||value.previous===CACHE)){
    await completeShell(await caches.keys());
    return;
  }
  await (await caches.open(CACHE)).addAll(ASSETS);
})()));
self.addEventListener('message',event=>{
  if(event.data?.type!=='activate-approved'||!event.source?.id)return;
  event.waitUntil((async()=>{
    // Legacy shells cannot establish the execution barrier. Their messages
    // must not bypass it during the first upgrade to a cooperating release.
    const locks=await self.navigator?.locks?.query();
    // Web Locks clientId and ServiceWorker Client.id are different namespaces.
    // Bind the execution lock to a per-attempt witness in the same namespace.
    const witness=event.data.witness;
    const owner=typeof witness==='string'&&/^poke-ciel-shell-owner-[0-9a-f-]{36}$/.test(witness)
      ?locks?.held?.find(lock=>lock.name===witness&&lock.mode==='exclusive'):null;
    if(!owner?.clientId||!locks?.held?.some(lock=>lock.name==='poke-ciel-shell-execution'&&lock.mode==='exclusive'&&lock.clientId===owner.clientId)){
      event.source.postMessage({type:'activation-blocked'});
      return;
    }
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    // Consent in one tab must not replace the worker under another active battle.
    if(clients.length===1&&clients[0].id===event.source.id)return self.skipWaiting();
    event.source.postMessage({type:'activation-blocked'});
  })().catch(()=>event.source.postMessage({type:'activation-failed'})));
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const keys=await caches.keys();
  const previous=await predecessor(keys);
  // Eviction after install must not publish an incomplete offline release.
  await completeShell(keys);
  // Failed installs can have newer cache entries without ever being activated.
  await (await caches.open(STATE)).put(STATE_KEY,new Response(JSON.stringify({current:CACHE,previous}),{headers:{'Content-Type':'application/json'}}));
  await Promise.all(keys.filter(key=>isShell(key)&&key!==CACHE&&key!==previous).map(key=>caches.delete(key)));
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||url.pathname==='/api'||url.pathname.startsWith('/api/'))return;
  if(event.request.mode==='navigate'){event.respondWith(caches.open(CACHE).then(cache=>cache.match('/')).catch(()=>undefined).then(response=>response?.ok?response:fetch(event.request)));return}
  if(ASSETS.includes(url.pathname)){event.respondWith(caches.open(CACHE).then(cache=>cache.match(url.pathname)).catch(()=>undefined).then(response=>response?.ok?response:fetch(event.request)));return}
  // Never use the predecessor for navigation, API responses or private data.
  if(url.pathname.startsWith('/assets/'))event.respondWith(caches.keys().then(async keys=>{
    const previous=await predecessor(keys);
    const response=previous?await (await caches.open(previous)).match(url.pathname):undefined;
    return response;
  }).catch(()=>undefined).then(response=>response?.ok?response:fetch(event.request)));
});
`;
        entries.push(["sw.js", "worker", source]);
        const cache = `poke-ciel-shell-${shellVersion(entries)}`;
        this.emitFile({
          type: "asset",
          fileName: "sw.js",
          source: source.replace("__SHELL_CACHE__", JSON.stringify(cache)),
        });
      },
    },
  ],
});
