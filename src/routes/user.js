// Routes: map /api/users URLs to controller functions
import { Router } from 'express';
import asyncHandler from '../middlewares/asyncHandler.js';
import * as user from '../controllers/user.js';

const router = Router();

router.route('/').get(asyncHandler(user.getUsers)).post(asyncHandler(user.createUser));
router
  .route('/:id')
  .get(asyncHandler(user.getUserById))
  .put(asyncHandler(user.updateUser))
  .delete(asyncHandler(user.deleteUser));

export default router;
