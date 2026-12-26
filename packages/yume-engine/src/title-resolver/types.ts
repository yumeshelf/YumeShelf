export type TitleResolverDirEntry =
  | string
  | {
      readonly name: string;
      isDirectory(): boolean;
      isSymbolicLink?(): boolean;
    };

export interface TitleResolverFileSystem {
  readdir(
    dirPath: string,
    options?: { withFileTypes?: boolean }
  ): Promise<readonly TitleResolverDirEntry[]>;
  readFile(filePath: string, encoding?: BufferEncoding): Promise<string | Buffer>;
  realpath?(targetPath: string): Promise<string>;
}
