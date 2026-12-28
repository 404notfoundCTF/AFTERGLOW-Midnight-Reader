import React, { useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { useArchiveStore } from '../../stores/archiveStore';

async function collectFilesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const collected: File[] = [];
  const items = Array.from(dt.items ?? []);

  const readEntry = (entry: FileSystemEntry): Promise<File[]> =>
    new Promise((resolve) => {
      if (entry.isFile) {
        (entry as FileSystemFileEntry).file(
          (f) => resolve([f]),
          () => resolve([]),
        );
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        const allEntries: FileSystemEntry[] = [];
        const readBatch = () => {
          reader.readEntries(
            async (batch) => {
              if (batch.length === 0) {
                const nested = await Promise.all(allEntries.map(readEntry));
                resolve(nested.flat());
              } else {
                allEntries.push(...batch);
                readBatch();
              }
            },
            () => resolve([]),
          );
        };
        readBatch();
      } else {
        resolve([]);
      }
    });

  const entries = items
    .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => Boolean(e));

  if (entries.length > 0) {
    const nested = await Promise.all(entries.map(readEntry));
    collected.push(...nested.flat());
  } else {
    collected.push(...Array.from(dt.files ?? []));
  }
  return collected;
}

export const DropOverlay: React.FC = () => {
  const [dragging, setDragging] = useState(false);
  const { uploadFiles, setTab } = useArchiveStore();

  useEffect(() => {
    let depth = 0;

    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (!e.dataTransfer) return;
      const files = await collectFilesFromDataTransfer(e.dataTransfer);
      if (files.length > 0) {
        const currentTab = useArchiveStore.getState().tab;
        if (currentTab !== 'library' && currentTab !== 'shelves' && currentTab !== 'import') {
          setTab('library');
        }
        void uploadFiles(files);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [setTab, uploadFiles]);

  if (!dragging) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0B0C]/90 flex items-center justify-center p-6 backdrop-blur-xs">
      <div className="w-full max-w-2xl h-80 border-2 border-dashed border-[var(--gold-primary)] bg-[#181717]/90 flex flex-col items-center justify-center text-center px-6">
        <Upload className="w-10 h-10 text-[var(--gold-highlight)] mb-4" />
        <p className="font-mono-archive text-xs tracking-[0.25em] text-[var(--gold-primary)] uppercase">
          DROP INTO THE ARCHIVE
        </p>
        <h2 className="text-2xl font-semibold text-[var(--text-primary)] mt-2">将书籍放入午夜书屋</h2>
        <p className="text-sm text-[var(--text-secondary)] mt-2">
          支持批量导入 · 支持单本电子书、多选文件或整个文件夹（EPUB / TXT / PDF / CBZ / CBR / MD / HTML / MOBI / AZW3 / FB2）
        </p>
      </div>
    </div>
  );
};
