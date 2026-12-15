'use client';

// Map-page / draw-field map. All GIS behaviour lives in GisMap (basemaps,
// layers, measure, drawing); this wrapper only picks the page height variant.

import React from 'react';
import GisMap, { type GisMapProps } from './GisMap';

export { calculatePolygonAreaFeddan } from '@/lib/fieldPresets';

export default function SplitFieldMap(props: Omit<GisMapProps, 'variant'>) {
  return <GisMap {...props} variant="page" />;
}
