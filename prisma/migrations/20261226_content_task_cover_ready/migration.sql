-- Momento en que alguien marcó la portada como hecha sin subir la imagen.
-- Aditivo: columna nullable, no altera datos existentes.
ALTER TABLE "ContentTask" ADD COLUMN "coverReadyAt" TIMESTAMP(3);
