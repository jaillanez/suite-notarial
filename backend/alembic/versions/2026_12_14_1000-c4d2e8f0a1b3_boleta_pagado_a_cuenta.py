"""ddjj_boletas: pagado_a_cuenta (la rectificativa descuenta lo ya pagado)

Si la DDJJ original tiene boletas pagas, la boleta de la rectificativa cobra la diferencia. Lo
descontado queda fijo en la boleta, como el resto de sus importes (SNAP).

El downgrade falla si ya hay boletas con pago a cuenta: sin la columna su total no cuadraría.

Revision ID: c4d2e8f0a1b3
Revises: 358c779359e3
Create Date: 2026-12-14 10:00:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c4d2e8f0a1b3"
down_revision: Union[str, None] = "358c779359e3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

GUARD_FN = """
CREATE OR REPLACE FUNCTION ddjj_boletas_a_cuenta_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.pagado_a_cuenta IS DISTINCT FROM OLD.pagado_a_cuenta THEN
        RAISE EXCEPTION 'ddjj_boletas: lo descontado en una boleta emitida no cambia'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
"""


def upgrade() -> None:
    op.add_column(
        "ddjj_boletas",
        sa.Column(
            "pagado_a_cuenta", sa.Numeric(precision=15, scale=2), server_default="0", nullable=False
        ),
    )
    op.create_check_constraint(
        op.f("ck_ddjj_boletas_pagado_a_cuenta"),
        "ddjj_boletas",
        "pagado_a_cuenta >= 0 AND pagado_a_cuenta <= total_en_termino",
    )
    op.drop_constraint(op.f("ck_ddjj_boletas_total_cuadra"), "ddjj_boletas", type_="check")
    op.create_check_constraint(
        op.f("ck_ddjj_boletas_total_cuadra"),
        "ddjj_boletas",
        "total_a_pagar = total_en_termino - pagado_a_cuenta + interes_mora",
    )
    op.execute(GUARD_FN)
    op.execute(
        "CREATE TRIGGER ddjj_boletas_a_cuenta_guard BEFORE UPDATE ON ddjj_boletas "
        "FOR EACH ROW EXECUTE FUNCTION ddjj_boletas_a_cuenta_guard()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS ddjj_boletas_a_cuenta_guard ON ddjj_boletas")
    op.execute("DROP FUNCTION IF EXISTS ddjj_boletas_a_cuenta_guard()")
    op.drop_constraint(op.f("ck_ddjj_boletas_total_cuadra"), "ddjj_boletas", type_="check")
    op.create_check_constraint(
        op.f("ck_ddjj_boletas_total_cuadra"),
        "ddjj_boletas",
        "total_a_pagar = total_en_termino + interes_mora",
    )
    op.drop_constraint(op.f("ck_ddjj_boletas_pagado_a_cuenta"), "ddjj_boletas", type_="check")
    op.drop_column("ddjj_boletas", "pagado_a_cuenta")
