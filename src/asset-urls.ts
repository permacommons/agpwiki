import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

const versionedAssetUrl = (relativePath: string) => {
  const fullPath = path.resolve(PUBLIC_DIR, relativePath);
  const contents = fs.readFileSync(fullPath);
  const hash = createHash('sha256').update(contents).digest('hex').slice(0, 8);
  return `/static/${relativePath}?v=${hash}`;
};

export const layoutAssets = {
  forumJs: versionedAssetUrl('scripts/forum.js'),
  discussionJs: versionedAssetUrl('scripts/discussion.js'),
  discussionStateJs: versionedAssetUrl('scripts/discussion-state.js'),
  formLanguageSelectorJs: versionedAssetUrl('scripts/form-language-selector.js'),
  markdownPreviewJs: versionedAssetUrl('scripts/markdown-preview.js'),
  siteCss: versionedAssetUrl('styles/site.css'),
  logoSvg: versionedAssetUrl('images/agpedia-logo.svg'),
  iconSvg: versionedAssetUrl('images/agpedia-icon.svg'),
  searchJs: versionedAssetUrl('scripts/search.js'),
  metaTooltipsJs: versionedAssetUrl('scripts/meta-tooltips.js'),
  wikiLinkPreviewsJs: versionedAssetUrl('scripts/wiki-link-previews.js'),
  tableScrollHintsJs: versionedAssetUrl('scripts/table-scroll-hints.js'),
  tocJs: versionedAssetUrl('scripts/toc.js'),
  proposalJs: versionedAssetUrl('scripts/proposal.js'),
  toolsMenuJs: versionedAssetUrl('scripts/tools-menu.js'),
  recentMediaGridJs: versionedAssetUrl('scripts/recent-media-grid.js'),
  notificationPanelJs: versionedAssetUrl('scripts/notification-panel.js'),
  mentionSuggestJs: versionedAssetUrl('scripts/mention-suggest.js'),
  editorToolbarJs: versionedAssetUrl('scripts/editor-toolbar.js'),
  accountReviewJs: versionedAssetUrl('scripts/account-review.js'),
};
