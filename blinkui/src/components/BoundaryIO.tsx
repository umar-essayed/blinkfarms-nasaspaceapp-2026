'use client';

// Boundary import/export controls (r14). Import reads the file on the
// device only (size checked before reading), parses with strict bounds
// (lib/fieldIO), and hands the validated ring to the page for map
// preview — saving stays the normal server-validated flow. Export
// downloads the stored ring exactly as saved.

import React, { useRef, useState } from 'react';
import type { LatLon } from '@/lib/fieldPresets';
import {
  MAX_IMPORT_BYTES,
  boundaryFileName,
  boundaryImportErrorMessage,
  boundaryImportNote,
  boundaryToGeoJson,
  boundaryToKml,
  parseBoundaryFile,
  type BoundaryImportOk,
} from '@/lib/fieldIO';
import { DownloadIcon, UploadIcon } from './Icons';
import { Alert } from './ui';

export function downloadTextFile(fileName: string, text: string, mime: string) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportBoundaryButtons({
  ring,
  fieldName,
  ar,
  compact = false,
}: {
  ring: LatLon[];
  fieldName: string;
  ar: boolean;
  compact?: boolean;
}) {
  const cls = compact
    ? 'inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-white px-3 text-xs font-bold text-[#243023] border border-[#384536]/10 shadow-xs active:scale-95 transition-all'
    : 'bf-btn bf-btn-secondary min-h-[48px] px-4 text-sm font-black';
  const name = fieldName.trim() || (ar ? 'حقلّي' : 'My field');
  return (
    <>
      <button
        type="button"
        className={cls}
        onClick={() =>
          downloadTextFile(
            boundaryFileName(name, 'geojson'),
            boundaryToGeoJson(ring, name),
            'application/geo+json'
          )
        }
      >
        <DownloadIcon className="h-4 w-4" size={16} />
        GeoJSON
      </button>
      <button
        type="button"
        className={cls}
        onClick={() =>
          downloadTextFile(
            boundaryFileName(name, 'kml'),
            boundaryToKml(ring, name),
            'application/vnd.google-earth.kml+xml'
          )
        }
      >
        <DownloadIcon className="h-4 w-4" size={16} />
        KML
      </button>
    </>
  );
}

export function ImportBoundaryButton({
  ar,
  onImported,
}: {
  ar: boolean;
  onImported: (result: BoundaryImportOk) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const handleFile = async (file: File) => {
    setError(null);
    setNote(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setError(boundaryImportErrorMessage('too_large', ar));
      return;
    }
    setReading(true);
    try {
      const text = await file.text();
      const result = parseBoundaryFile(file.name, text);
      if (!result.ok) {
        setError(boundaryImportErrorMessage(result.error, ar));
        return;
      }
      setNote(boundaryImportNote(result, ar));
      onImported(result);
    } catch {
      setError(
        ar
          ? 'ما قدرناش نقرا الملف — حاول تاني.'
          : 'Could not read the file — try again.'
      );
    } finally {
      setReading(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={reading}
          aria-busy={reading}
          className="bf-btn bf-btn-secondary min-h-[48px] px-4 text-sm font-black disabled:opacity-60"
          onClick={() => inputRef.current?.click()}
        >
          <UploadIcon className="h-5 w-5" size={20} />
          {reading
            ? ar ? 'بيقرا الملف…' : 'Reading file…'
            : ar ? 'استورد حدود جاهزة' : 'Import a boundary'}
        </button>
        <p className="min-w-0 flex-1 text-[11px] font-semibold leading-relaxed text-[#576855]">
          {ar ? (
            <>
              <bdi>GeoJSON</bdi> أو <bdi>KML</bdi> (<bdi>WGS84</bdi>) — هتتعاين على
              الخريطة قبل الحفظ. <bdi>Shapefile</bdi> غير مدعوم حاليًا.
            </>
          ) : (
            'GeoJSON or KML (WGS84) — previewed on the map before saving. Shapefile not supported yet.'
          )}
        </p>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".geojson,.json,.kml,application/geo+json,application/vnd.google-earth.kml+xml"
        className="sr-only"
        aria-label={ar ? 'اختر ملف حدود GeoJSON أو KML' : 'Choose a GeoJSON or KML boundary file'}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // same file can be re-picked after an error
          if (file) void handleFile(file);
        }}
      />
      {error && (
        <Alert tone="danger" className="mt-2">
          {error}
        </Alert>
      )}
      {note && !error && (
        <Alert tone="info" className="mt-2">
          {note}
        </Alert>
      )}
    </div>
  );
}
