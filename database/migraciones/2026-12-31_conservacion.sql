-- =====================================================================
--  2026-12-31 · Motivo de baja (egreso) para la conservación de datos
--  - alumnos.motivo_baja: 'baja' o 'egreso' (terminó el 6° semestre). NULL mientras está activo.
--    Las bajas que ya existían quedan como 'baja'. Los dos motivos siguen los mismos plazos de
--    conservación (scripts/limpieza-datos.js, que corre deploy/limpieza-datos.sh cada día).
--  - sp_listar_alumnos devuelve motivo_baja (el panel muestra "Egresó" en lugar de "Dado de baja").
--  Se puede correr más de una vez. Igual a lo que trae database/schema.sql. La aplica
--  deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-31_conservacion.sql
-- =====================================================================

DROP PROCEDURE IF EXISTS `aqr_tmp_ddl`;
DELIMITER ;;
-- Ejecuta p_sql solo si p_falta es verdadero (condición sobre information_schema).
CREATE PROCEDURE `aqr_tmp_ddl`(IN p_falta BOOLEAN, IN p_sql TEXT)
BEGIN
    IF p_falta THEN
        SET @aqr_sql = p_sql;
        PREPARE aqr_stmt FROM @aqr_sql;
        EXECUTE aqr_stmt;
        DEALLOCATE PREPARE aqr_stmt;
    END IF;
END ;;
DELIMITER ;

CALL aqr_tmp_ddl(NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'alumnos' AND COLUMN_NAME = 'motivo_baja'),
    'ALTER TABLE alumnos ADD COLUMN motivo_baja enum(''baja'',''egreso'') DEFAULT NULL AFTER baja_en');
UPDATE alumnos SET motivo_baja = 'baja' WHERE activo = FALSE AND motivo_baja IS NULL;

DROP PROCEDURE IF EXISTS `sp_listar_alumnos`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_alumnos`()
BEGIN
    SELECT a.id, a.nombre, a.id_grupo, a.grado, a.foto_url, a.activo, a.baja_en, a.motivo_baja,
           COUNT(t.id_padre) AS total_tutores,
           CAST(COALESCE(SUM(p.telegram_vinculado), 0) AS UNSIGNED) AS tutores_con_telegram,
           GROUP_CONCAT(p.nombre ORDER BY p.nombre SEPARATOR ', ') AS tutores
    FROM alumnos a
    LEFT JOIN alumno_tutores t ON t.id_alumno = a.id
    LEFT JOIN padres p ON p.id = t.id_padre
    GROUP BY a.id
    ORDER BY a.nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `aqr_tmp_ddl`;
