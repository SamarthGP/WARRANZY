import express from 'express';
import { getServerConfig } from '../config.js';
import { createSessionMiddleware } from '../middleware/authMiddleware.js';
import {
  dispatchSingleWarrantyReminder,
  enrichWarranty,
  validateWarrantyBody,
} from './perBillService.js';

/**
 * Routes acting on an individual bill / warranty record:
 * create, single read (`GET /:id`), edit (`PUT /:id`), delete (`DELETE /:id`),
 * receipt view/download (`GET /:id/receipt`), and single-item reminder (`POST /:id/send-reminder`).
 */
export function createPerBillRouter({ dbStore, mailer = null }) {
  const router = express.Router();
  router.use(createSessionMiddleware({ allowQuery: true }));

  router.post('/', async (req, res) => {
    const parsed = validateWarrantyBody(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    try {
      const phoneFallback =
        parsed.data.phoneNumber ||
        (dbStore.findUserByEmail
          ? (await dbStore.findUserByEmail(req.userEmail))?.phone || ''
          : '');
      const created = await dbStore.createWarranty(
        req.userEmail,
        { ...parsed.data, phoneNumber: phoneFallback },
        req.body?.receipt
      );
      return res.status(201).json({
        success: true,
        item: enrichWarranty(created),
        message: 'Warranty item saved.',
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message || 'Unable to save warranty item.',
      });
    }
  });

  router.get('/:id', async (req, res) => {
    const record = await dbStore.getWarrantyById(req.userEmail, req.params.id);
    if (!record) {
      return res.status(404).json({
        success: false,
        message: 'Warranty item not found.',
      });
    }
    return res.json({
      success: true,
      item: enrichWarranty(record),
    });
  });

  router.put('/:id', async (req, res) => {
    const parsed = validateWarrantyBody(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    try {
      const updated = await dbStore.updateWarranty(
        req.userEmail,
        req.params.id,
        parsed.data,
        req.body?.receipt,
        Boolean(req.body?.removeReceipt)
      );
      if (!updated) {
        return res.status(404).json({
          success: false,
          message: 'Warranty item not found.',
        });
      }
      return res.json({
        success: true,
        item: enrichWarranty(updated),
        message: 'Warranty item updated.',
      });
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        success: false,
        message: err.message || 'Unable to update warranty item.',
      });
    }
  });

  router.delete('/:id', async (req, res) => {
    const removed = await dbStore.deleteWarranty(req.userEmail, req.params.id);
    if (!removed) {
      return res.status(404).json({
        success: false,
        message: 'Warranty item not found.',
      });
    }
    return res.json({ success: true, message: 'Warranty item deleted.' });
  });

  router.get('/:id/receipt', async (req, res) => {
    const record = await dbStore.getWarrantyById(req.userEmail, req.params.id);
    if (!record || !record.receipt?.fileName) {
      return res.status(404).json({
        success: false,
        message: 'Receipt not found for this warranty.',
      });
    }

    const fileData = await dbStore.readReceiptFile(record.receipt.fileName);
    if (!fileData?.buffer) {
      return res.status(404).json({
        success: false,
        message: 'Receipt file could not be loaded.',
      });
    }

    const isDownload =
      req.query?.download === '1' || req.query?.download === 'true';
    res.setHeader(
      'Content-Type',
      record.receipt.mimeType || fileData.mimeType || 'application/octet-stream'
    );
    const safeName = String(record.receipt.originalName || 'receipt').replace(/["\r\n]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`
    );
    return res.send(fileData.buffer);
  });

  router.post('/:id/send-reminder', async (req, res) => {
    const result = await dispatchSingleWarrantyReminder({
      dbStore,
      mailer,
      ownerEmail: req.userEmail,
      warrantyId: req.params.id,
      previewOnly: Boolean(req.body?.previewOnly),
      config: getServerConfig(),
    });
    return res.status(result.status).json(result.body);
  });

  return router;
}
