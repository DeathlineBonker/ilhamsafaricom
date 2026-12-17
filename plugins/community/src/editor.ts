// ED-41: canonical editor entry point. New code imports from here,
// not from the historically-named wysiwyg.ts (the TipTap core; the
// file rename itself is deferred until the R2 slash/mention work in
// that file lands, to avoid a whole-file conflict). One core, three
// explicit profiles, lazy loading — no fourth editor world.
export {
  initWysiwyg, wysiwygOf, youtubeId, filterSlashCommands, SLASH_COMMANDS,
  type SlashCommand, type SlashCommandId, type Wysiwyg,
} from "./wysiwyg";
export {
  EDITOR_PROFILES, editorProfile, starterKitSwitches,
  charCountState, downgradeWarnings,
  type EditorProfile, type EditorProfileName, type CharCountState,
} from "./editor-profiles";
export {
  loadEditor, preloadEditor, initEditor, installLazyEditors,
} from "./editor-loader";
export {
  draftKey, saveDraft, loadDraft, clearDraft, pruneDrafts,
  DRAFT_TTL_MS, type DraftIdentity,
} from "./editor-drafts";
export { cleanPastedHtml, type PasteCleanup } from "./editor-paste";
export {
  uploadImages, uploadImageWithRetry, validateImageFile, validateUploadFile,
  compressImageIfLarge, UPLOAD_ACCEPT, UPLOAD_MAX_BYTES,
} from "./media/upload-client";
export { recognizeEmbed, uploadAccept } from "./media/registry";
