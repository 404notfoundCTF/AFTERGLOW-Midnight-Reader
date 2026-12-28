import React, { useRef } from 'react';
import { FileUp, FolderOpen, X } from 'lucide-react';
import { useArchiveStore } from '../../stores/archiveStore';

export const ImportModal: React.FC = () => {
  const { importModalOpen, setImportModalOpen, uploadFiles, uploadProgress, tab, setTab } = useArchiveStore();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);

  if (!importModalOpen) return null;

  const handleSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const arr = Array.from(files);
    setImportModalOpen(false);
    // Keep user on library shelf (or import tab) so live 3D bookshelf 0->1 and N->N+k updates are immediately visible
    if (tab !== 'library' && tab !== 'shelves' && tab !== 'import') {
      setTab('library');
    }
    void uploadFiles(arr);
  };

  return (
    <div
      data-modal-open="true"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onClick={(e) => e.target === e.currentTarget && setImportModalOpen(false)}
    >
      <div className="w-full max-w-lg bg-[var(--bg-secondary)] border border-[var(--gold-primary)]/40 p-6">
        <div className="flex items-center justify-between pb-4 border-b border-[var(--border-subtle)]">
          <div>
            <span className="font-mono-archive text-[11px] text-[var(--gold-primary)]">ARCHIVE INGESTION</span>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">导入电子书到本地书库</h3>
          </div>
          <button
            type="button"
            onClick={() => setImportModalOpen(false)}
            className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-[var(--text-secondary)] mt-4 leading-relaxed">
          支持 EPUB / TXT (UTF-8, GBK, GB18030, Big5) / PDF / CBZ / CBR / MD / HTML / MOBI / AZW3 / FB2。
          系统会自动计算 SHA-256 去重，提取封面与章节目录，也可直接将文件拖入页面任意位置或放入 <code className="text-[var(--gold-primary)]">library_data/inbox/</code>。
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-5">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex flex-col items-center justify-center gap-2 p-6 border border-[var(--gold-primary)]/35 bg-[#0B0B0C] hover:border-[var(--gold-highlight)] text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <FileUp className="w-6 h-6 text-[var(--gold-primary)]" />
            <span className="text-sm font-medium">选择电子书文件</span>
            <span className="text-[11px] text-[var(--text-secondary)]">支持单本或多选批量导入</span>
          </button>

          <button
            type="button"
            onClick={() => folderRef.current?.click()}
            className="flex flex-col items-center justify-center gap-2 p-6 border border-[var(--border-subtle)] bg-[#0B0B0C] hover:border-[var(--gold-primary)] text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <FolderOpen className="w-6 h-6 text-[var(--gold-primary)]" />
            <span className="text-sm font-medium">选择整个文件夹</span>
            <span className="text-[11px] text-[var(--text-secondary)]">浏览器授权后递归扫描导入</span>
          </button>
        </div>

        {uploadProgress !== null && (
          <div className="mt-4">
            <div className="flex justify-between text-xs text-[var(--gold-primary)] mb-1">
              <span>正在上传至本地后端...</span>
              <span className="font-mono-archive">{uploadProgress}%</span>
            </div>
            <div className="h-1.5 bg-[#0B0B0C] overflow-hidden">
              <div className="h-full bg-[var(--gold-primary)] transition-all" style={{ width: `${uploadProgress}%` }} />
            </div>
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          multiple
          accept=".epub,.txt,.pdf,.cbz,.cbr,.md,.markdown,.html,.htm,.mobi,.azw3,.azw,.kf8,.fb2"
          onChange={(e) => handleSelected(e.target.files)}
          className="hidden"
        />
        <input
          ref={folderRef}
          type="file"
          // @ts-expect-error webkitdirectory is standard in Chromium/Edge/Firefox/Safari
          webkitdirectory=""
          multiple
          onChange={(e) => handleSelected(e.target.files)}
          className="hidden"
        />
      </div>
    </div>
  );
};
