from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.product import Product
from app.schemas.product import ProductRead

router = APIRouter(prefix="/api/v1/products", tags=["products"])


@router.get("", response_model=list[ProductRead])
def list_products(db: Session = Depends(get_db)) -> list[ProductRead]:
    """Return the product catalogue in stable ID order."""
    products = db.scalars(select(Product).order_by(Product.id.asc())).all()
    return [ProductRead.model_validate(product) for product in products]
