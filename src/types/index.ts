import { SshClientType } from '../services/ssh.service';

export interface FileItem {
    name: string;
    isDirectory: boolean;
    size: number;
    modifyTime: number;
}

export interface ConnectionData {
    host: string;
    port: string;
    username: string;
    password?: string;
    privateKeyPath?: string;
    passphrase?: string;
    type: 'password' | 'key' | 'docker';
    clientType?: SshClientType;
    containerId?: string;
    containerName?: string;
}

export interface TransferProgress {
    fileName: string;
    progress: number;
    direction: 'upload' | 'download';
} 