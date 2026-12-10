jest.mock('@/cloud/auth', () => ({ deploymentMode: 'cloud', idToken: jest.fn(async () => 'firebase-id-token') }));
jest.mock('@/cloud/api', () => ({ backendUrl: 'https://backend.example', cloudRequest: jest.fn() }));
jest.mock('isomorphic-git', () => ({ clone: jest.fn(async () => {}), push: jest.fn(async () => ({})) }));
jest.mock('@isomorphic-git/lightning-fs', () => jest.fn().mockImplementation(() => ({})));

import * as git from 'isomorphic-git';
import { cloudRequest } from '@/cloud/api';
import GitHubUtils from '@/GitHubUtils';

describe('GitHubUtils in cloud mode', () => {
  it('clones through the backend relay with the Firebase token and no PAT or CORS proxy', async () => {
    await GitHubUtils.cloneRepo('kana-shii/local manga');
    const opts = git.clone.mock.calls[0][0];
    expect(opts.url).toBe('https://backend.example/git/kana-shii/local%20manga.git');
    expect(opts.headers).toEqual({ Authorization: 'Bearer firebase-id-token' });
    expect(opts.corsProxy).toBeUndefined();
    expect(opts.onAuth).toBeUndefined();
  });

  it('pushes without sending any PAT', async () => {
    await GitHubUtils.pushOnly({}, 'kana-shii', 'server');
    const opts = git.push.mock.calls[0][0];
    expect(opts.onAuth).toBeUndefined();
    expect(JSON.stringify(opts)).not.toContain('server');
  });

  it('lists repositories through the backend in the github-api shape', async () => {
    cloudRequest.mockResolvedValueOnce({ repos: [{ fullName: 'a/b', private: true, defaultBranch: 'main', canPush: true }], hasMore: false });
    const repos = await GitHubUtils.getAllRepos('a', 'server');
    expect(repos).toEqual([{ full_name: 'a/b', private: true, default_branch: 'main', permissions: { push: true } }]);
  });

  it('reads and writes topics through the backend', async () => {
    cloudRequest.mockResolvedValueOnce({ names: ['cubari-source'] });
    const r = await GitHubUtils.getTopics('a/b');
    expect(r.data.names).toEqual(['cubari-source']);
    expect(cloudRequest).toHaveBeenLastCalledWith('/api/github/topics', { query: { repo: 'a/b' } });
  });

  it('rejects invalid repository names synchronously, before any backend or sign-in call', () => {
    for (const bad of [null, 123, '', 'a', 'a/b/c', ' /b']) {
      expect(() => GitHubUtils.getTopics(bad)).toThrow('Invalid repository full name');
      expect(() => GitHubUtils.setTopics(['x'], bad)).toThrow('Invalid repository full name');
    }
    expect(cloudRequest).not.toHaveBeenCalled();
  });
});
