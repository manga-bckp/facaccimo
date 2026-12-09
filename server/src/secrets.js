'use strict';

const NOT_FOUND = 5;
const FAILED_PRECONDITION = 9;

// A single Secret Manager secret that holds one JSON value. Writing adds a new
// version and destroys the older ones, so only one copy is ever retrievable.
class SecretStore {
  constructor(client, project, secretId, { cacheMs = 5 * 60 * 1000, now = () => Date.now() } = {}) {
    this.client = client;
    this.parent = `projects/${project}/secrets/${secretId}`;
    this.cacheMs = cacheMs;
    this.now = now;
    this.cached = undefined;
    this.cachedAt = 0;
  }

  async read() {
    if (this.cached !== undefined && this.now() - this.cachedAt < this.cacheMs) return this.cached;
    let value = null;
    try {
      const [version] = await this.client.accessSecretVersion({ name: `${this.parent}/versions/latest` });
      value = JSON.parse(Buffer.from(version.payload.data).toString('utf8'));
    } catch (e) {
      // No secret or no enabled version both mean "nothing saved".
      if (e.code !== NOT_FOUND && e.code !== FAILED_PRECONDITION) throw e;
    }
    this.cached = value;
    this.cachedAt = this.now();
    return value;
  }

  async write(value) {
    const [added] = await this.client.addSecretVersion({
      parent: this.parent,
      payload: { data: Buffer.from(JSON.stringify(value), 'utf8') },
    });
    this.cached = value;
    this.cachedAt = this.now();
    await this.destroyAllExcept(added.name);
  }

  async clear() {
    await this.destroyAllExcept(null);
    this.cached = null;
    this.cachedAt = this.now();
  }

  async destroyAllExcept(keepName) {
    const [versions] = await this.client.listSecretVersions({ parent: this.parent, filter: 'state:(ENABLED OR DISABLED)' });
    for (const v of versions) {
      if (v.name !== keepName) await this.client.destroySecretVersion({ name: v.name });
    }
  }
}

module.exports = { SecretStore };
