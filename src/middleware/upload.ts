// ══════════════════════════════════════════════════════════════════════
// Multer Upload Middleware (Memory Storage for Direct R2 Upload)
// ══════════════════════════════════════════════════════════════════════

import multer, { FileFilterCallback } from 'multer';
import { Request, Response, NextFunction } from 'express';
import appConfig from '../config/app';
import { verifyFileSignature, UploadProfile } from '../utils/fileSignature';

// Memory storage keeps file buffers in RAM so they can be dispatched to Cloudflare R2
const storage = multer.memoryStorage();

// Allowed image mime types for tenant logos and avatars
const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/svg+xml',
];

// Allowed document types for project files and attachments
const ALLOWED_DOC_TYPES = [
  ...ALLOWED_IMAGE_TYPES,
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/x-zip-compressed',
];

const imageFilter = (_req: Request, file: Express.Multer.File, cb: FileFilterCallback) => {
  if (!file.originalname || file.originalname.trim() === '') {
    return cb(null, false);
  }
  if (ALLOWED_IMAGE_TYPES.includes(file.mimetype.toLowerCase())) {
    cb(null, true);
  } else {
    cb(new Error('Invalid image format. Allowed formats: PNG, JPG, JPEG, WebP, SVG.'));
  }
};

const documentFilter = (_req: Request, file: Express.Multer.File, cb: FileFilterCallback) => {
  if (!file.originalname || file.originalname.trim() === '') {
    return cb(null, false);
  }
  if (ALLOWED_DOC_TYPES.includes(file.mimetype.toLowerCase())) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Allowed formats: PDF, Word, Excel, CSV, Text, Zip, and Images.'));
  }
};

export const uploadLogo = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max for logos
  fileFilter: imageFilter,
});

export const uploadDocument = multer({
  storage,
  limits: { fileSize: appConfig.maxFileSize || 15 * 1024 * 1024 }, // 15 MB
  fileFilter: documentFilter,
});

// Data imports: .csv / .xlsx only, 5 MB, one file. Content is verified after upload.
const spreadsheetFilter = (_req: Request, file: Express.Multer.File, cb: FileFilterCallback) => {
  const name = String(file.originalname || '').toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.xlsx')) cb(null, true);
  else cb(new Error('Upload a .csv or .xlsx file.'));
};

const spreadsheetMulter = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 20, fieldSize: 1024 },
  fileFilter: spreadsheetFilter,
});

/** Single spreadsheet upload that reports problems as a flash message instead of a 500. */
export function uploadSpreadsheet(field: string, redirectTo: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    spreadsheetMulter.single(field)(req, res, (err: any) => {
      if (err) {
        const message =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'The file is larger than 5 MB. Split it into smaller files.'
            : err.message || 'The upload failed.';
        if (req.xhr || req.headers.accept?.includes('application/json')) {
          res.status(400).json({ ok: false, error: 'Invalid file', message });
          return;
        }
        req.flash('error', message);
        res.redirect(redirectTo);
        return;
      }
      if (!req.body) req.body = {};
      next();
    });
  };
}

/**
 * Post-multer content check. multer's fileFilter only sees the browser-supplied
 * mimetype; this inspects the buffered bytes so a renamed executable or HTML file
 * cannot pass as a PDF, image or spreadsheet. Requests without a file pass through
 * (each handler decides whether a file is required).
 */
export function verifyUpload(profile: UploadProfile, redirectTo: (req: Request) => string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const file = req.file;
    if (!file) return next();
    const check = verifyFileSignature(file.originalname, file.buffer, profile);
    if (check.ok) return next();

    if (req.xhr || req.headers.accept?.includes('application/json')) {
      res.status(400).json({ error: 'Invalid file', message: check.error });
      return;
    }
    req.flash('error', check.error || 'Invalid file.');
    res.redirect(redirectTo(req));
  };
}

export default {
  uploadLogo,
  uploadDocument,
  verifyUpload,
};
