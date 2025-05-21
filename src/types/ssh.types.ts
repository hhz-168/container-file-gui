export interface SshConfig {
    host: string;
    port: number;
    username: string;
    password?: string;
    privateKey?: Buffer;
    passphrase?: string;
    authType: 'password' | 'key' | 'docker';
    readyTimeout?: number;
    containerId?: string;
    containerName?: string;
}

export interface SshFileStats {
    filename: string;
    attrs: {
        isDirectory: () => boolean;
        size: number;
        mtime: number;
    };
}

export interface SshClient {
    connect(config: SshConfig): Promise<void>;
    disconnect(): void;
    sftp(): Promise<SftpClient>;
}

export interface SftpClient {
    type: 'sftp' | 'scp' | 'docker';
    readdir(path: string): Promise<SshFileStats[]>;
    mkdir(path: string): Promise<void>;
    rmdir(path: string): Promise<void>;
    unlink(path: string): Promise<void>;
    rename(oldPath: string, newPath: string): Promise<void>;
    createReadStream(path: string): NodeJS.ReadableStream;
    createWriteStream(path: string): NodeJS.WritableStream;
    stat(path: string): Promise<{ size: number; isDirectory: () => boolean }>;
}

export interface ContainerInfo {
    id: string;
    name: string;
    status: string;
    image: string;
} 