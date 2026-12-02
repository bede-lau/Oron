import {HttpError} from './auth';
import {matchGroceryProduct} from './grocery-basket';
import {hodmedodRecipeUrl,readHodmedodRecipe} from './hodmedod-recipe';
import {reserveMonitorRead} from './monitor-limits';
import type {Data} from './store';

export type StudentRecipePreview={
 source:{title:string;url:string};
 matched:{ingredient:string;product:string}[];
 unmatched:string[];
};

function ingredientName(ingredient:string){
 // A recipe's mass does not specify a retail pack. Leave alternatives and
 // preparation modifiers intact so that they cannot match an exact alias.
 return ingredient.replace(/^\d+(?:[.,]\d+)?\s*(?:kg|g|grams?|kilograms?)\b\s*/iu,'').replace(/^dried\s+/iu,'');
}

export async function previewStudentRecipe(scope:string,input:Data):Promise<StudentRecipePreview>{
 if(Object.keys(input).sort().join(',')!=='operation,url')throw new HttpError(400,'Send only the recipe link.');
 const url=hodmedodRecipeUrl(input.url);
 if(!url)throw new HttpError(400,'Paste a Hodmedod’s recipe article link.');
 if(!await reserveMonitorRead('publisher',Date.now(),scope))throw new HttpError(429,'The recipe lookup limit was reached. Try again in a minute.');
 let recipe;
 try{recipe=await readHodmedodRecipe(url);}
 catch(error){
  if(error instanceof HttpError)throw error;
  throw new HttpError(502,'Could not read a complete ingredient list. Open the recipe or describe your grocery request instead.');
 }
 const matched:StudentRecipePreview['matched']=[],unmatched:string[]=[];
 for(const ingredient of recipe.ingredients){
  const product=matchGroceryProduct(ingredientName(ingredient));
  if(product)matched.push({ingredient,product});
  else unmatched.push(ingredient);
 }
 return {source:{title:recipe.title,url:url.href},matched,unmatched};
}
