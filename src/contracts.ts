import type { ImageFormat } from './photo/sniff.ts';

/** Draft v2 contracts (docs/architecture.md). No HTTP API of our own: tiles are static z/x/y MVT behind an edge cache. */
export type LonLat = readonly [longitude: number, latitude: number];
export type Meters = number;
export type ImagePixels = number;
export type Point = readonly [x: ImagePixels, y: ImagePixels];
/** A curve arrives along the incoming handle and leaves along the outgoing handle. */
export interface PenPoint { at: Point; in?: Point; out?: Point }
/** Feather spans both sides of the outline, half on each side. */
export type MaskMode = 'add' | 'subtract' | 'intersect';
export interface MaskRect { x: number; y: number; width: number; height: number }
export interface MaskPrompt { x: number; y: number; positive: boolean }
interface MaskOpBase { mode: MaskMode; featherPx: ImagePixels }
type MaskGeometry =
  | { tool: 'pen'; points: readonly PenPoint[] }
  | { tool: 'lasso'; points: readonly Point[] }
  /** Brush diameter at half opacity. */
  | { tool: 'brush'; points: readonly Point[]; sizePx: ImagePixels }
  /** Rings use interleaved original-photo x/y. A negative candidate means the model's preferred candidate. */
  | { tool: 'smart'; rings: readonly Float32Array[]; prompts: readonly MaskPrompt[]; box?: MaskRect; candidate: number;
      view: MaskRect; selection?: { region: MaskRect; hint?: MaskRect; slot: 'view' | 'crop' }; candidateOrder?: readonly number[] };
export type MaskOp = MaskOpBase & MaskGeometry & { id: number; inverted: boolean };
export type DraftMaskOp = MaskOpBase & MaskGeometry & { id?: number; inverted?: boolean };
export interface MaskLayer {
  id: number;
  name: string;
  hidden: boolean;
  inverted: boolean;
  components: readonly MaskOp[];
}
/** Replay in order in oriented photo pixels. Opaque areas place the photo in front of the map.
 * Keep only in page memory, like the photo itself. Never persist, transmit, log or include in errors. */
export type Mask = readonly MaskLayer[];
/** Terrain/contours are excluded from the current product scope. */
export type LayerId = 'roads' | 'hiking' | 'water' | 'places';
/** `roads.kind`; classified at build time by data/roads.yml. */
export type RoadKind = 'major' | 'standard' | 'all';
export type PlaceKind = 'city' | 'town' | 'village' | 'peak' | 'landmark';
/** A language code as map names use it: en, it, ja, zh (simplified), zh-Hant. */
export type LabelLanguage = string;
/** A tile absent from the archive is `ready` with no features, not an error. */
export type TileState = 'loading' | 'ready' | 'failed';
export type DetailOffset = -1 | 0 | 1 | 2;

export interface TileKey {
  z: number;
  x: number;
  y: number;
}

/** Pinned in the tool build; a name is never reused, so tiles are cached as immutable. */
export interface Tileset {
  /** e.g. 'roads-2026' → `${baseUrl}/${name}/{z}/{x}/{y}.mvt` */
  name: string;
  baseUrl: string;
  maxZoom: number;
  landmarkMinZoom: number;
  sourceTimestamp: string;
  attribution: string;
}

/** A hit from the local fuzzy search or the cascade; queries never leave the browser. */
export interface PlaceResult {
  id?: number;
  matchedName?: string;
  /** Present alongside a Chinese display name, to match and label the place in other languages. */
  englishName?: string;
  kind: 'city' | 'landmark' | 'coordinate';
  /** GeoNames feature code for landmarks, e.g. 'MUS' or 'PK'. */
  featureCode?: string;
  name: string;
  coordinate: LonLat;
  countryCode?: string;
  admin1Code?: string;
  admin1?: string;
}

export interface PlaceSearch {
  /** Runs over already-loaded geo data; coordinate-like input yields a 'coordinate' result first. */
  search(query: string, limit: number): PlaceResult[];
}

/** Never persist, serialize to network, include in telemetry, or attach to an error. */
export interface PhotoSession {
  file: File;
  /** Reuse the same orientation and decode path when loading source pixels for export. */
  exifOrientation: number | null;
  sourceFormat: ImageFormat;
  orientedWidthPx: ImagePixels;
  orientedHeightPx: ImagePixels;
  /** Kept in memory for restoring the photo's original position. */
  exifLocation: LonLat | null;
}

/** The one place a map singles out: the landmark chosen, or whichever stands where the photo was taken (no name). */
export interface MapFocus {
  coordinate: LonLat;
  name?: string;
  englishName?: string;
  customId?: number;
}

/** A label placed by the user. Its name and coordinate stay in page memory. */
export interface CustomLandmark { id: number; name: string; coordinate: LonLat | null }

export interface LocationChoice {
  coordinate: LonLat;
  source: 'exif' | 'search' | 'coordinate';
  /** Present when the source is search. */
  place?: PlaceResult;
  /** Carried over when the map is dragged, which changes the center but not what the photo is of. */
  focus?: MapFocus | null;
}

export interface MapComposition {
  centerPx: readonly [ImagePixels, ImagePixels];
  widthPx: ImagePixels;
  heightPx: ImagePixels;
  /** Symbol sizes follow this scale, independently of the width of a rectangular crop. */
  scalePx: ImagePixels;
  style: {
    color: 'auto' | `#${string}`;
    lineScale: number;
    /** Roads, trails and water. */
    lineOpacity: number;
    /** Place names and their markers, including the focus. */
    labelOpacity: number;
  };
  rotationDegrees: number;
  shape: 'circle' | 'square' | 'rectangle';
  /** Independent of layer size: one isotropic geographic scale for both axes. */
  metersPerImagePixel: Meters;
  geographicCenter: LonLat;
  /** Which roads are drawn and how closely, and how much deeper than the source pixels' zoom to read. Never from the screen. */
  detailOffset: DetailOffset;
  visibleLayers: Record<LayerId, boolean>;
  labels: {
    language: LabelLanguage;
    /** The languages of the place on the map. In these, a place's own name is the right one. */
    localLanguages: readonly LabelLanguage[];
    maxCount: number;
    /** Cities, towns and districts. Off by default: named areas crowd the map, while landmarks are what people look for. */
    showAreas: boolean;
    focus: MapFocus | null;
    custom: readonly CustomLandmark[];
  };
  /** How wide the fade along each edge is. Style's fadeInside says how it lies across that edge. */
  feather: {
    circlePx: ImagePixels;
    squarePx: readonly [top: ImagePixels, right: ImagePixels, bottom: ImagePixels, left: ImagePixels];
    rectanglePx: readonly [top: ImagePixels, right: ImagePixels, bottom: ImagePixels, left: ImagePixels];
  };
  /**
   * What gets drawn, in the layer's own coordinates: the layer and its fade, cut off at the photo's edges so that a wide
   * fade costs no more than the photo itself. Without it, just the layer.
   */
  raster?: { x: number; y: number; width: number; height: number };
}

export interface StableRelease {
  version: string;
  commit: string;
  artifactSha256: string;
  /** The tileset this build reads; switching tilesets requires a new release. */
  tilesetName: string;
  /** Bumped when layer names, kinds or attributes change. */
  tileSchemaVersion: number;
  assetBasePath: string;
}
