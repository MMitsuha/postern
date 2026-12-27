export const maxVersionsPerFile = 10
export const maxHistoryMiB = 32

export type FileVersion = { id: string; savedAt: number; bytes: number }
export type FileHistoryState = { enabled: boolean; versions: FileVersion[] }
export interface FileHistoryAPI {
  fileHistory(sessionId: string, path: string): Promise<FileHistoryState>
  setFileHistory(sessionId: string, path: string, enabled: boolean): Promise<FileHistoryState>
  readFileVersion(sessionId: string, path: string, id: string): Promise<string>
  clearFileHistory(sessionId: string, path: string): Promise<FileHistoryState>
}
