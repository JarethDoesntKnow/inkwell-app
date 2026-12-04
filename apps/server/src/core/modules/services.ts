import { projectAccess, requireUser } from '../../auth.js';
import { db } from '../../db.js';
import { readDoc, withDoc } from '../../collab.js';
/** Existing authorization and document operations, exposed without feature imports. */
export const services = Object.freeze({ projectAccess, requireUser, db, readDoc, withDoc });
export type ServerServices = typeof services;
