import { mount, flushPromises } from '@vue/test-utils';
import RepoList from '@/components/RepoList';

// Mock GitHubUtils to avoid network
jest.mock('@/GitHubUtils', () => ({
  __esModule: true,
  default: { getAllRepos: jest.fn().mockResolvedValue([{ full_name: 'a/repo' }, { full_name: 'b/repo' }]) }
}));

describe('RepoList', () => {
  it('filters repos by typed query', async () => {
    const wrapper = mount(RepoList, { props: { username: 'u', pat: 'p' }, global: { config: { globalProperties: { $message: { warning: jest.fn(), error: jest.fn() } } } } });
    await flushPromises();
    await wrapper.vm.$nextTick();
    wrapper.setData({ showDropdown: true, repo: 'a' });
    await wrapper.vm.$nextTick();
    expect(wrapper.vm.filteredDataObj.length).toBe(1);
    expect(wrapper.vm.filteredDataObj[0].full_name).toBe('a/repo');
  });

  it('selectRepo emits repo-selected', async () => {
    const wrapper = mount(RepoList, { props: { username: 'u', pat: 'p' }, global: { config: { globalProperties: { $message: { warning: jest.fn(), error: jest.fn() } } } } });
    await flushPromises();
    wrapper.vm.selectRepo({ full_name: 'a/repo' });
    expect(wrapper.emitted('repo-selected')).toBeTruthy();
    expect(wrapper.vm.repo).toBe('a/repo');
  });
});
