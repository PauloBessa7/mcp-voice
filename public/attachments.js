// Anexos do chat: colar (Cmd+V) / arrastar -> upload imediato -> chips acima do campo.
// Funções puras no topo (testáveis); a classe AttachmentTray cuida do DOM.
(function (root) {
    const MAX_BYTES = 25 * 1024 * 1024;

    function formatSize(n) {
        n = Number(n) || 0;
        if (n >= 1048576) return (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
        if (n >= 1024) return Math.round(n / 1024) + ' KB';
        return n + ' B';
    }

    function isImage(mime) { return /^image\/(png|jpe?g|gif|webp)$/i.test(String(mime || '')); }

    // Erro em pt-BR ou null se o arquivo pode subir.
    function validateFile(file) {
        if (!file || !file.size) return 'Arquivo vazio.';
        if (file.size > MAX_BYTES) return 'Arquivo grande demais (máximo 25 MB).';
        return null;
    }

    // Arquivos de um DataTransfer (paste ou drop), ignorando itens que não são arquivo.
    function filesFrom(dataTransfer) {
        if (!dataTransfer) return [];
        if (dataTransfer.files && dataTransfer.files.length) return Array.from(dataTransfer.files);
        return Array.from(dataTransfer.items || []).filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    }

    // Colar imagem da área de transferência vem sem nome: dá um nome com extensão.
    function fileName(file) {
        if (file.name && file.name !== 'image.png') return file.name;
        const ext = (String(file.type).split('/')[1] || 'png').replace('jpeg', 'jpg');
        return 'colado-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.' + ext;
    }

    async function upload(baseUrl, file, fetchFn) {
        const bad = validateFile(file);
        if (bad) throw new Error(bad);
        const r = await (fetchFn || fetch)(baseUrl + '/api/attachments', {
            method: 'POST',
            headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(fileName(file)) },
            body: file,
        });
        let data = null;
        try { data = await r.json(); } catch (e) { /* sem corpo */ }
        if (!r.ok) throw new Error((data && data.error) || 'Não foi possível anexar o arquivo.');
        return data;
    }

    class AttachmentTray {
        constructor(container, opts) {
            this.container = container;
            this.baseUrl = opts.baseUrl;
            this.onError = opts.onError || function () {};
            this.onChange = opts.onChange || function () {};
            this.items = []; // anexos já enviados ao servidor
            this.uploading = 0;
        }

        get ids() { return this.items.map(a => a.id); }
        get busy() { return this.uploading > 0; }

        async addFiles(files) {
            for (const file of files) {
                this.uploading++;
                const chip = this.renderChip({ name: fileName(file), size: file.size, kind: isImage(file.type) ? 'image' : 'file', pending: true, previewFile: file });
                try {
                    const att = await upload(this.baseUrl, file);
                    chip.remove();
                    this.items.push(att);
                    this.renderChip(att);
                } catch (e) {
                    chip.remove();
                    this.onError(e.message || 'Falha ao anexar.');
                } finally {
                    this.uploading--;
                    this.onChange();
                }
            }
        }

        renderChip(att) {
            const chip = document.createElement('div');
            chip.className = 'attach-chip' + (att.pending ? ' pending' : '');
            if (att.id) chip.dataset.attachmentId = att.id;
            if (att.kind === 'image') {
                const img = document.createElement('img');
                img.alt = att.name;
                img.src = att.url ? this.baseUrl + att.url : URL.createObjectURL(att.previewFile);
                chip.appendChild(img);
            } else {
                const ic = document.createElement('span');
                ic.className = 'attach-ic';
                ic.innerHTML = root.Icons ? root.Icons.icon('terminal', 18) : '';
                chip.appendChild(ic);
            }
            const label = document.createElement('span');
            label.className = 'attach-name';
            label.textContent = att.name;
            label.title = att.name + ' · ' + formatSize(att.size);
            chip.appendChild(label);
            const x = document.createElement('button');
            x.type = 'button';
            x.className = 'attach-remove';
            x.title = 'Remover anexo';
            x.setAttribute('aria-label', 'Remover anexo ' + att.name);
            x.innerHTML = root.Icons ? root.Icons.icon('close', 12) : '×';
            x.addEventListener('click', () => {
                this.items = this.items.filter(a => a.id !== att.id);
                chip.remove();
                this.onChange();
            });
            if (!att.pending) chip.appendChild(x);
            this.container.appendChild(chip);
            return chip;
        }

        // Entrega os ids e esvazia a bandeja (os chips seguem junto da mensagem).
        take() {
            const ids = this.ids;
            this.items = [];
            this.container.textContent = '';
            this.onChange();
            return ids;
        }
    }

    root.Attachments = { MAX_BYTES, formatSize, isImage, validateFile, filesFrom, fileName, upload, AttachmentTray };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.Attachments;
})(typeof window !== 'undefined' ? window : globalThis);
