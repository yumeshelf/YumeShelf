export interface LibraryFileHandle {
  writeFile(data: string, encoding?: BufferEncoding): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface LibraryFileStat {
  readonly size?: number;
  readonly mode?: number;
  readonly mtimeMs?: number;
  readonly ino?: number;
  isFile?(): boolean;
  isDirectory?(): boolean;
}

export interface ILibraryFileSystem {
  writeFile(filePath: string, data: string): Promise<void>;
  open?(filePath: string, flags: string): Promise<LibraryFileHandle>;
  readFile?(filePath: string, encoding: BufferEncoding): Promise<string>;
  stat?(filePath: string): Promise<LibraryFileStat>;
  chmod?(filePath: string, mode: number): Promise<void>;
  rename?(oldPath: string, newPath: string): Promise<void>;
  copyFile?(src: string, dest: string): Promise<void>;
  unlink?(filePath: string): Promise<void>;
  mkdir?(filePath: string, options?: { recursive?: boolean }): Promise<string | undefined | void>;
  access?(filePath: string): Promise<void>;
  exists?(filePath: string): Promise<boolean>;
  readonly isNativeNodeFs?: true;
}
