import mongoose from 'mongoose';

export const rectSchema = new mongoose.Schema(
  {
    x: { type: Number, required: true, min: 0, max: 1 },
    y: { type: Number, required: true, min: 0, max: 1 },
    w: { type: Number, required: true, min: 0, max: 1 },
    h: { type: Number, required: true, min: 0, max: 1 },
  },
  { _id: false }
);

const chunkSchema = new mongoose.Schema(
  {
    documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', required: true, index: true },
    chunkId: { type: String, required: true },
    page: { type: Number, required: true },
    order: { type: Number, required: true },
    type: {
      type: String,
      enum: ['heading', 'paragraph', 'list_item', 'caption', 'table', 'image_region'],
      required: true,
    },
    text: { type: String, required: true },
    rects: [rectSchema],
    bbox: { type: rectSchema, required: true },
    fontSize: { type: Number, default: 10 },
    column: { type: Number, default: 0 },
    // image_region only: what part of a figure this is, hierarchy parent, and flow graph links
    parentRegionId: { type: String },
    regionRole: { type: String },
    regionSeq: { type: Number },
    regionConfidence: { type: String, enum: ['high', 'low'], default: 'high' },
    figure: { type: String },
    label: { type: String },
    regionNext: [{ type: String }],
    regionNextIds: [{ type: String }],
    regionFromId: { type: String },
    regionToId: { type: String },
    // polygon contour & shape metadata for accurate non-rectangular highlighting
    regionPolygon: [{ x: { type: Number }, y: { type: Number }, _id: false }],
    regionPathType: { type: String, enum: ['rect', 'polygon', 'polyline'], default: 'rect' },
    regionShapeType: { type: String },
    // Dense semantic embedding for hybrid retrieval (excluded from default client queries)
    embedding: { type: [Number], select: false },
  },
  { timestamps: false }
);

chunkSchema.index({ documentId: 1, chunkId: 1 }, { unique: true });
chunkSchema.index({ documentId: 1, order: 1 });

export const Chunk = mongoose.model('Chunk', chunkSchema);

