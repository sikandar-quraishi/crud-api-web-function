// Routes — maps URLs to controller functions (mounted at /api/users)
import { Router } from 'express';
import * as user from '../controllers/user.js';

const router = Router();

router.route('/').get(user.getUsers).post(user.createUser);
router.route('/:id').get(user.getUserById).put(user.updateUser).delete(user.deleteUser);

export default router;
