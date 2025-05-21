// Docker 容器选择器相关功能
document.addEventListener('DOMContentLoaded', () => {
    const dockerSelect = document.getElementById('dockerContainerSelect');
    
    // 当下拉框被点击时获取容器列表
    dockerSelect.addEventListener('mousedown', async (e) => {
        try {
            // 通过 VSCode API 调用后端获取容器列表
            window.vscode.postMessage({
                type: 'getDockerContainers'
            });
        } catch (error) {
            console.error('Failed to fetch docker containers:', error);
        }
    });

    // 当选择改变时
    dockerSelect.addEventListener('change', (e) => {
        const selectedContainerId = e.target.value;
        if (selectedContainerId) {
            window.vscode.postMessage({
                type: 'selectDockerContainer',
                containerId: selectedContainerId
            });
        }
    });

    // 监听来自扩展的消息
    window.addEventListener('message', event => {
        const message = event.data;
        switch (message.type) {
            case 'dockerContainers':
                // 清空现有选项
                dockerSelect.innerHTML = '<option value="">Select Docker Container...</option>';
                
                // 添加容器选项
                if (message.containers && Array.isArray(message.containers)) {
                    message.containers.forEach(container => {
                        const option = document.createElement('option');
                        option.value = container.id;
                        option.textContent = `${container.names[0]} (${container.id.substring(0, 12)})`;
                        dockerSelect.appendChild(option);
                    });
                }
                break;
        }
    });
}); 