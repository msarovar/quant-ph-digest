// Minimal GitHub Gist transport for syncing app state across devices.
window.GistSync = (() => {
  "use strict";

  const API = "https://api.github.com";
  const FILE = "quant-ph-digest.json";
  const DESCRIPTION = "quant-ph digest: keywords and saved papers (synced by the web app)";

  async function api(token, path, { method = "GET", body } = {}) {
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(API + path, {
      method, headers, cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const err = new Error(`GitHub ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  const fileBody = (doc) => ({ files: { [FILE]: { content: JSON.stringify(doc, null, 1) } } });

  return {
    async whoami(token) {
      return (await api(token, "/user")).login;
    },

    async find(token) {
      for (let page = 1; page <= 10; page++) {
        const list = await api(token, `/gists?per_page=100&page=${page}`);
        const hit = list.find((g) => g.files && g.files[FILE]);
        if (hit) return hit.id;
        if (list.length < 100) break;
      }
      return null;
    },

    async load(token, id) {
      const gist = await api(token, `/gists/${id}`);
      const file = gist.files && gist.files[FILE];
      if (!file) {
        const err = new Error("Sync file missing from gist");
        err.status = 404;
        throw err;
      }
      // The API inlines at most ~1 MB; larger files must be fetched from raw_url.
      const text = file.truncated ? await (await fetch(file.raw_url, { cache: "no-store" })).text() : file.content;
      return JSON.parse(text);
    },

    async create(token, doc) {
      const gist = await api(token, "/gists", { method: "POST", body: { description: DESCRIPTION, public: false, ...fileBody(doc) } });
      return gist.id;
    },

    async save(token, id, doc) {
      await api(token, `/gists/${id}`, { method: "PATCH", body: fileBody(doc) });
    },
  };
})();
