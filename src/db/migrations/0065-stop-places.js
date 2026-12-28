/** Bus stops on the map (docs/13 §12.3 TP9). */
export const up = ['ALTER TABLE transport_stops ADD COLUMN latitude DECIMAL(10,7) NULL AFTER pickup_time, ADD COLUMN longitude DECIMAL(10,7) NULL AFTER latitude'];
export const down = ['ALTER TABLE transport_stops DROP COLUMN latitude, DROP COLUMN longitude'];
