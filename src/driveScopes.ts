export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_METADATA_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";
export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
// Full read/write/delete over the whole Drive. Restricted scope — only requested when the user opts
// in (enableFullDriveAccess), so the plugin can act on files it didn't upload (e.g. delete a
// picked/searched item). Supersedes drive.readonly, so we drop that one when this is requested.
export const DRIVE_FULL_SCOPE = "https://www.googleapis.com/auth/drive";
