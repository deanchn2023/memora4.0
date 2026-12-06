/* Mock API：签名与未来网关接口保持一致，当前只返回演示数据 */
(function () {
  'use strict';

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clone = (v) => JSON.parse(JSON.stringify(v));

  const api = {
    // TODO: replace with GET /api/engineering/projects
    async listProjects() {
      await delay(120);
      return clone(window.Mock.projects);
    },

    // TODO: replace with GET /api/engineering/releases?projectId=...
    async listReleases(projectId) {
      await delay(160);
      return clone(window.Mock.releases.filter((r) => r.projectId === projectId));
    },

    // TODO: replace with GET /api/engineering/releases/:id
    async getRelease(id) {
      await delay(80);
      return clone(window.Mock.releases.find((r) => r.id === id) || null);
    },

    // TODO: replace with POST /api/engineering/releases
    async saveRelease(payload) {
      await delay(520);
      const release = clone(payload);
      release.id = 'rel_' + Date.now().toString(36);
      release.date = '2026-12-03';
      release.time = new Date().toTimeString().slice(0, 5);
      release.duration = '—';
      release.operator = '我';
      window.Mock.releases.unshift(release);
      return { ok: true, release: clone(release) };
    },

    // TODO: replace with GET /api/engineering/context?projectId=&env=
    async reuseRelease(id) {
      await delay(240);
      const release = window.Mock.releases.find((r) => r.id === id);
      if (!release) return { ok: false, error: 'RELEASE_NOT_FOUND' };
      const targets = window.Mock.targetSets[release.targetSet] || {};
      return {
        ok: true,
        envVars: clone(release.envVars || window.Mock.envSets[release.envSet] || []),
        servers: clone(release.servers || targets.servers || []),
        databases: clone(release.databases || targets.databases || []),
        docs: clone(release.docs || [])
      };
    },

    // TODO: replace with GET /api/engineering/docs?projectId=&type=
    async listDocs(projectId) {
      await delay(120);
      return clone(window.Mock.docs.filter((d) => d.projectId === projectId));
    },

    // TODO: replace with POST /api/engineering/vault/unlock
    async unlockVault(password, touchId) {
      await delay(480);
      if (!touchId && password !== 'demo123') {
        return { ok: false, error: 'BAD_PASSWORD' };
      }
      return { ok: true };
    },

    // TODO: replace with GET /api/engineering/vault/profiles
    async listVaultProfiles(projectId) {
      await delay(180);
      return clone(window.Mock.vaultProfiles.filter((p) => !projectId || p.projectId === projectId));
    },

    // TODO: replace with GET /api/engineering/vault/profiles/:id
    async getVaultProfile(id) {
      await delay(100);
      return clone(window.Mock.vaultProfiles.find((p) => p.id === id) || null);
    },

    // TODO: replace with POST /api/engineering/vault/reveal
    async revealSecret() {
      await delay(160);
      return { ok: true };
    }
  };

  window.EngineeringApi = api;
})();
