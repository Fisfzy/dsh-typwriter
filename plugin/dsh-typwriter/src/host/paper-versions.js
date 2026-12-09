import * as paper from './paper-git.js';
import { PaperRemotes } from './paper-remotes.js';

export function createPaperVersions({ getActiveRoot, pickDirectory }) {
  const remotes = new PaperRemotes({ pickDirectory });
  const running = new Set();
  const operations = {
    status: (root) => paper.paperStatus(root),
    save: (root, { name, paths }) => paper.savePaper(root, name, paths),
    files: (root, { hash }) => paper.versionFiles(root, hash),
    compare: (root, { hash, path }) => paper.comparePaper(root, hash, path),
    restore: (root, { hash, path }) => paper.restorePaper(root, hash, path),
    readExcerpts: (root, { hash, path }) => paper.readExcerpts(root, hash, path),
    restoreExcerpt: (root, { hash, path, revision, oldRange, currentRange }) => paper.restoreExcerpt(root, hash, path, revision, oldRange, currentRange),
    undo: (root, { id }) => paper.undoRestore(root, id),
    inspect: (root) => remotes.inspect(root),
    prepareBinding: (root, { url, branch }) => remotes.prepareBinding(root, url, branch),
    bind: (root, { token }) => remotes.bindReviewed(root, token),
    create: (root, { name, branch }) => remotes.createPrivate(root, name, branch),
    clone: (root, { url, name }) => remotes.clone(root, url, name),
    prepareUpload: (root) => remotes.prepareUpload(root),
    upload: (root, { token, visibility }) => remotes.upload(root, token, visibility)
  };
  const readonly = new Set(['status', 'files', 'compare', 'readExcerpts', 'inspect', 'prepareBinding']);

  return async function handle(action, root, input = {}) {
    if (!Object.hasOwn(operations, action)) return { ok: false, code: 'unsupported' };
    try {
      const active = await paper.projectRoot(root, await getActiveRoot());
      if (readonly.has(action)) return { ok: true, value: await operations[action](active, input) };
      if (running.has(active)) return { ok: false, code: 'busy' };
      running.add(active);
      try {
        return { ok: true, value: await operations[action](active, input) };
      } finally {
        running.delete(active);
      }
    } catch (e) {
      // Git and gh errors may include an address or credentials. Only send fixed error codes.
      return { ok: false, code: e instanceof paper.PaperGitError ? e.code : 'git-error' };
    }
  };
}
