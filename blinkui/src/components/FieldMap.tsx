'use client';

// Dashboard field map. All GIS behaviour lives in GisMap (basemaps, layers,
// measure, drawing); this wrapper only picks the dashboard height variant.

import React from 'react';
import GisMap, { type GisMapProps } from './GisMap';

export default function FieldMap(props: Omit<GisMapProps, 'variant'>) {
  return <GisMap {...props} variant="dashboard" />;
}
