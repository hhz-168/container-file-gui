import { SshClient, SshConfig, SftpClient, SshFileStats } from '../../types/ssh.types';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { Readable, Writable } from 'stream';

const execAsync = promisify(exec);

interface ContainerInfo {
    id: string;
    name: string;
    status: string;
    image: string;
}

export class DockerClientWrapper implements SshClient {
    private _config?: SshConfig;
    private _activeStreams: Set<any> = new Set();
    private _isConnected: boolean = false;

    constructor() {
        console.log('DockerClientWrapper initialized');
    }

    private async withRetry<T>(
        operation: () => Promise<T>,
        operationName: string,
        retryCount = 1,
        retryDelay = 2000
    ): Promise<T> {
        for (let attempt = 1; attempt <= retryCount; attempt++) {
            try {
                return await operation();
            } catch (error: any) {
                console.error(`${operationName} attempt ${attempt} failed:`, error.message);
                
                if (attempt === retryCount) {
                    throw error;
                }
                
                const delay = retryDelay * Math.pow(2, attempt - 1);
                console.log(`Waiting ${delay}ms before retry ${attempt + 1}...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
        throw new Error(`${operationName} failed after ${retryCount} attempts`);
    }

    private async execCommand(cmd: string, description: string): Promise<string> {
        console.log(`Executing command (${description}):`, cmd);
        try {
            const { stdout, stderr } = await execAsync(cmd);
            if (stderr) {
                console.warn(`Command warning (${description}):`, stderr);
            }
            return stdout;
        } catch (error) {
            console.error(`Command failed (${description}):`, error);
            throw error;
        }
    }

    private getContainerIdentifier(): string {
        if (!this._config) {
            throw new Error('Configuration not initialized');
        }
        return this._config.containerId || this._config.containerName || '';
    }

    public async connect(config: SshConfig): Promise<void> {
        try {
            console.log('Attempting to connect to docker container:', config.containerId || config.containerName);
            
            const containerId = config.containerId || config.containerName;
            if (!containerId) {
                throw new Error('Container ID or name is required');
            }

            // 檢查容器是否存在且運行中
            // Windows 使用雙引號，Linux/Unix 使用單引號
            const quote = process.platform === 'win32' ? '"' : "'";
            const checkCmd = `docker container inspect -f ${quote}{{.State.Running}}${quote} ${containerId}`;
            const result = await this.withRetry(
                () => this.execCommand(checkCmd, 'Docker Container Check'),
                'Docker Container Check'
            );

            if (result.trim() !== 'true') {
                throw new Error('Container is not running');
            }
            
            this._config = config;
            this._isConnected = true;
            console.log('Connection successful');
        } catch (error: any) {
            this._isConnected = false;
            console.error('Connection failed:', error);
            if (error.message.includes('command not found')) {
                throw new Error('docker command not found in system');
            }
            throw error;
        }
    }

    public disconnect(): void {
        // 清理所有活動的流
        for (const stream of this._activeStreams) {
            try {
                stream.destroy();
            } catch (error) {
                console.error('Error destroying stream:', error);
            }
        }
        this._activeStreams.clear();
        this._isConnected = false;
    }

    public async sftp(): Promise<SftpClient> {
        if (!this._isConnected || !this._config) {
            throw new Error('Not connected to container');
        }

        const containerId = this.getContainerIdentifier();

        return {
            type: 'docker',
            readdir: async (remotePath: string) => {
                const escapedPath = remotePath.replace(/(["'$\\])/g, '\\$1');
                const cmd = `docker exec ${containerId} ls -la "${escapedPath}"`;
                const { stdout } = await this.withRetry(
                    () => execAsync(cmd),
                    `List directory: ${remotePath}`
                );
                
                const lines = stdout.split('\n').slice(1);
                return lines
                    .filter(line => line.trim())
                    .map(line => {
                        const parts = line.split(/\s+/);
                        const isDir = line.startsWith('d');
                        const size = parseInt(parts[4]);
                        const name = parts.slice(8).join(' ');
                        
                        return {
                            filename: name,
                            attrs: {
                                isDirectory: () => isDir,
                                size: size,
                                mtime: Math.floor(Date.now() / 1000)
                            }
                        } as SshFileStats;
                    })
                    .filter(item => item.filename !== '.' && item.filename !== '..');
            },

            mkdir: async (remotePath: string) => {
                const escapedPath = remotePath.replace(/(["'$\\])/g, '\\$1');
                const cmd = `docker exec ${containerId} mkdir -p "${escapedPath}"`;
                await this.withRetry(
                    () => execAsync(cmd),
                    `Create directory: ${remotePath}`
                );
            },

            rmdir: async (remotePath: string) => {
                const escapedPath = remotePath.replace(/(["'$\\])/g, '\\$1');
                const cmd = `docker exec ${containerId} rm -rf "${escapedPath}"`;
                await this.withRetry(
                    () => execAsync(cmd),
                    `Remove directory: ${remotePath}`
                );
            },

            unlink: async (remotePath: string) => {
                const escapedPath = remotePath.replace(/(["'$\\])/g, '\\$1');
                const cmd = `docker exec ${containerId} rm -f "${escapedPath}"`;
                await this.withRetry(
                    () => execAsync(cmd),
                    `Delete file: ${remotePath}`
                );
            },

            rename: async (oldPath: string, newPath: string) => {
                const escapedOldPath = oldPath.replace(/(["'$\\])/g, '\\$1');
                const escapedNewPath = newPath.replace(/(["'$\\])/g, '\\$1');
                const cmd = `docker exec ${containerId} mv "${escapedOldPath}" "${escapedNewPath}"`;
                await this.withRetry(
                    () => execAsync(cmd),
                    `Rename file: ${oldPath} to ${newPath}`
                );
            },

            createReadStream: (remotePath: string) => {
                const tempFile = path.join(os.tmpdir(), `docker-download-${Date.now()}`);
                // 不对远程路径进行转义，而是直接用引号包裹
                const cmd = `docker cp "${containerId}:${remotePath}" "${tempFile}"`;
                
                const stream = new Readable({
                    read() {}
                }) as unknown as NodeJS.ReadableStream;

                this._activeStreams.add(stream);

                execAsync(cmd).then(() => {
                    const fileStream = fs.createReadStream(tempFile);
                    fileStream.on('data', (chunk) => {
                        stream.emit('data', chunk);
                    });
                    fileStream.on('end', () => {
                        fs.unlink(tempFile, () => {});
                        stream.emit('end');
                        this._activeStreams.delete(stream);
                    });
                    fileStream.on('error', (err) => {
                        console.error('Error reading temporary file:', err);
                        stream.emit('error', err);
                        fs.unlink(tempFile, () => {});
                        this._activeStreams.delete(stream);
                    });
                }).catch(err => {
                    console.error('Error downloading file:', err);
                    stream.emit('error', err);
                    this._activeStreams.delete(stream);
                    fs.unlink(tempFile, () => {});
                });

                return stream;
            },

            createWriteStream: (remotePath: string) => {
                const tempFile = path.join(os.tmpdir(), `docker-upload-${Date.now()}-${Math.random().toString(36).slice(2)}`);
                const stream = fs.createWriteStream(tempFile);
                
                this._activeStreams.add(stream);

                stream.on('finish', async () => {
                    try {
                        // 確保遠程目錄存在
                        const remoteDir = path.dirname(remotePath);
                        const mkdirCmd = `docker exec ${containerId} mkdir -p "${remoteDir}"`;
                        
                        await this.withRetry(
                            () => execAsync(mkdirCmd),
                            `Create remote directory: ${remoteDir}`
                        );

                        // 上传文件，使用相同的路径处理方式
                        const cmd = `docker cp "${tempFile}" "${containerId}:${remotePath}"`;
                        
                        await this.withRetry(
                            () => execAsync(cmd),
                            `Upload file: ${remotePath}`
                        );

                        fs.unlink(tempFile, () => {});
                        this._activeStreams.delete(stream);
                    } catch (err) {
                        stream.emit('error', err);
                        this._activeStreams.delete(stream);
                        fs.unlink(tempFile, () => {});
                    }
                });

                return stream;
            },

            stat: async (remotePath: string) => {
                try {
                    const escapedPath = remotePath.replace(/(["'$\\])/g, '\\$1');
                    // Windows 使用雙引號，Linux/Unix 使用單引號
                    const quote = process.platform === 'win32' ? '"' : "'";
                    const cmd = `docker exec ${containerId} stat --format=${quote}%s %F${quote} "${escapedPath}"`;
                    const { stdout } = await this.withRetry(
                        () => execAsync(cmd),
                        `Get file stats: ${remotePath}`
                    );
                    
                    const [size, type] = stdout.trim().split(' ');
                    return {
                        size: parseInt(size),
                        isDirectory: () => type.includes('directory')
                    };
                } catch (error: any) {
                    error.code = 'ENOENT';
                    throw error;
                }
            }
        };
    }

    /**
     * 获取所有容器列表（包括停止的容器）
     * @returns Promise<ContainerInfo[]> 容器信息数组
     */
    public async getContainers(): Promise<ContainerInfo[]> {
        try {
            // Windows 使用双引号，Linux/Unix 使用单引号
            const quote = process.platform === 'win32' ? '"' : "'";
            const cmd = `docker ps -a --format ${quote}{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Image}}${quote}`;
            
            const result = await this.withRetry(
                () => this.execCommand(cmd, 'Get All Containers'),
                'Get All Containers'
            );

            if (!result) {
                return [];
            }

            return result.trim().split('\n').filter(line => line).map((line: string) => {
                const [id, name, status, image] = line.split('\t');
                return { id, name, status, image };
            });
        } catch (error: any) {
            console.error('Failed to get containers:', error);
            throw error;
        }
    }

    /**
     * 获取运行中的容器列表
     * @returns Promise<ContainerInfo[]> 运行中的容器信息数组
     */
    public async getRunningContainers(): Promise<ContainerInfo[]> {
        try {
            // Windows 使用双引号，Linux/Unix 使用单引号
            const quote = process.platform === 'win32' ? '"' : "'";
            const cmd = `docker ps --format ${quote}{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Image}}${quote}`;
            
            const result = await this.withRetry(
                () => this.execCommand(cmd, 'Get Running Containers'),
                'Get Running Containers'
            );

            if (!result) {
                return [];
            }

            return result.trim().split('\n').filter(line => line).map((line: string) => {
                const [id, name, status, image] = line.split('\t');
                return { id, name, status, image };
            });
        } catch (error: any) {
            console.error('Failed to get running containers:', error);
            throw error;
        }
    }
} 